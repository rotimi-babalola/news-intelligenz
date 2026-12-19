import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type {
  Claim,
  ExplainerProvider,
  ProceedingBrief,
} from "../src/dip/explain/index.js";
import {
  answerSnapshotFingerprint,
  generateAnswerSummary,
  validateAnswerSummaryResponse,
  type AnswerSummarySectionRecord,
} from "../src/dip/explain/answer-summary.js";
import { RateLimitedError } from "../src/jobs/index.js";
import { countVisibleSectionClaims } from "../src/reader/answer-summary.js";
import { answerProceedings } from "../src/reader/ask.js";
import { decorateGroupedAnswer } from "../src/reader/source-context.js";
import { makeDossier } from "./dossier-fixture.js";

const unusedClient = {} as PrismaClient;

function makeMemorySummaryClient(options: { failWrite?: boolean } = {}) {
  const rows = new Map<string, { summary: unknown }>();
  const client = {
    readerSummary: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        rows.get(where.key) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { summary: unknown };
        update: { summary: unknown };
      }) => {
        if (options.failWrite) {
          throw new Error("simulated database write failure");
        }
        const summary = rows.has(where.key) ? update.summary : create.summary;
        rows.set(where.key, { summary });
        return { key: where.key, summary };
      },
    },
  } as unknown as PrismaClient;
  return { client, rows };
}

function makeSummaryProvider(
  identity: string,
  summarizeAnswer: ExplainerProvider["summarizeAnswer"],
): ExplainerProvider {
  return {
    identity,
    answerSummaryIdentity: identity,
    generate: async () => {
      throw new Error("unused");
    },
    verify: async () => {
      throw new Error("unused");
    },
    translate: async () => {
      throw new Error("unused");
    },
    translateTerms: async () => {
      throw new Error("unused");
    },
    summarizeAnswer,
  };
}

function sampleSections(
  overrides: Partial<AnswerSummarySectionRecord> = {},
): AnswerSummarySectionRecord[] {
  return [
    {
      proceedingApiId: "339848",
      reason: "answered",
      missing: [],
      claims: [
        {
          id: "c1",
          category: "direct",
          text: "The Federal Network Agency proposed reorganising electricity grid charges from 2029.",
          citationUrl: "/source/document/291709?page=1&step=701888",
          citationLabel: "Minor interpellation, p. 1",
        },
        {
          id: "c2",
          category: "direct",
          text: "Households remain on basic and usage prices while prosumers pay a basic-price surcharge.",
          citationUrl: "/source/document/291709?page=5&step=701888",
          citationLabel: "Minor interpellation, p. 5",
        },
      ],
      ...overrides,
    },
  ];
}

test("validateAnswerSummaryResponse strips unknown claim IDs and drops uncited statements", () => {
  const validated = validateAnswerSummaryResponse(
    {
      lead: {
        text: "  Grid charges are proposed to change from 2029.  ",
        claimIds: ["c1", "unknown-id", "c1"],
      },
      points: [
        {
          text: "Uncited statement should be dropped.",
          claimIds: ["bogus-1"],
        },
        {
          text: "No claim IDs at all should be dropped.",
          claimIds: [],
        },
        {
          text: "Households keep basic and usage pricing.",
          claimIds: ["c2", "unknown-2"],
        },
      ],
    },
    ["c1", "c2"],
  );

  assert.deepEqual(validated, {
    lead: {
      text: "Grid charges are proposed to change from 2029.",
      claimIds: ["c1"],
    },
    points: [
      {
        text: "Households keep basic and usage pricing.",
        claimIds: ["c2"],
      },
    ],
  });
});

test("validateAnswerSummaryResponse returns null when no valid cited points survive", () => {
  assert.equal(
    validateAnswerSummaryResponse(
      {
        lead: { text: "Valid lead.", claimIds: ["c1"] },
        points: [{ text: "Uncited point.", claimIds: ["unknown"] }],
      },
      ["c1"],
    ),
    null,
  );
  assert.equal(
    validateAnswerSummaryResponse(
      {
        lead: { text: "Uncited lead.", claimIds: [] },
        points: [{ text: "Only one point.", claimIds: ["c1"] }],
      },
      ["c1"],
    ),
    null,
  );
});

test("generateAnswerSummary salvages an uncited lead when 2+ valid points exist without caching the salvaged output", async () => {
  const { client, rows } = makeMemorySummaryClient();
  const dossier = makeDossier("339848");
  const provider = makeSummaryProvider("ans-v1", async () => ({
    lead: { text: "Uncited lead", claimIds: ["missing"] },
    points: [
      { text: "First valid cited point.", claimIds: ["c1"] },
      { text: "Second valid cited point.", claimIds: ["c2"] },
    ],
  }));

  const result = await generateAnswerSummary(
    client,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      sections: sampleSections(),
    },
    provider,
  );

  assert.deepEqual(result, {
    lead: { text: "First valid cited point.", claimIds: ["c1"] },
    points: [{ text: "Second valid cited point.", claimIds: ["c2"] }],
  });
  assert.equal(rows.size, 0);
});

test("generateAnswerSummary skips caching when a section has a transient failure", async () => {
  const { client, rows } = makeMemorySummaryClient();
  const dossier = makeDossier("339848");
  const provider = makeSummaryProvider("ans-v1", async () => ({
    lead: { text: "Draft grid charge reform.", claimIds: ["c1"] },
    points: [{ text: "Households keep basic prices.", claimIds: ["c2"] }],
  }));

  const result = await generateAnswerSummary(
    client,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      sections: [
        ...sampleSections(),
        {
          proceedingApiId: "340178",
          reason: "provider_busy",
          missing: [],
          transientFailure: true,
          claims: [],
        },
      ],
    },
    provider,
  );

  assert.ok(result);
  assert.equal(rows.size, 0);
});

test("generateAnswerSummary returns a valid summary even when cache persistence fails", async () => {
  const { client } = makeMemorySummaryClient({ failWrite: true });
  const dossier = makeDossier("339848");
  const provider = makeSummaryProvider("ans-v1", async () => ({
    lead: { text: "Draft grid charge reform.", claimIds: ["c1"] },
    points: [{ text: "Households keep basic prices.", claimIds: ["c2"] }],
  }));

  const result = await generateAnswerSummary(
    client,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      sections: sampleSections(),
    },
    provider,
  );

  assert.equal(result?.lead.text, "Draft grid charge reform.");
  assert.equal(result?.points.length, 1);
});

test("answerSnapshotFingerprint changes when dossier versions or brief claims change", () => {
  const d1 = makeDossier("339848", { proceedingVersionNo: 1 });
  const d2 = makeDossier("339848", { proceedingVersionNo: 2 });
  const baseSections = sampleSections();
  const changedClaimSections = sampleSections({
    claims: [
      {
        ...baseSections[0]!.claims[0]!,
        text: "Updated verified claim text.",
      },
    ],
  });

  const base = JSON.stringify(answerSnapshotFingerprint([d1], baseSections));
  const versionChanged = JSON.stringify(
    answerSnapshotFingerprint([d2], baseSections),
  );
  const claimChanged = JSON.stringify(
    answerSnapshotFingerprint([d1], changedClaimSections),
  );

  assert.notEqual(base, versionChanged);
  assert.notEqual(base, claimChanged);
});

function pageClaim(
  text: string,
  referenceId: string,
  page: number,
  stepId: string,
): Claim {
  return {
    text,
    quote: text,
    citation: {
      kind: "page",
      stepId,
      referenceId,
      page,
      url: `/source/document/${referenceId}?page=${page}&step=${stepId}`,
    },
  };
}

function stepClaim(text: string, stepId: string): Claim {
  return {
    text,
    quote: text,
    citation: {
      kind: "step",
      stepId,
      url: `/source/step/${stepId}`,
    },
  };
}

function makeBrief(
  proceedingApiId: string,
  overrides: Partial<ProceedingBrief> = {},
): ProceedingBrief {
  return {
    proceedingApiId,
    question: "How should electricity grid charges be reorganised from 2029?",
    language: "en",
    answerConfidence: "supported",
    retrievalRelevance: 0.85,
    missing: [],
    claims: {
      answer: [
        pageClaim(
          "The draft proposes reorganising grid charges from 2029.",
          "291709",
          1,
          `step-${proceedingApiId}`,
        ),
        pageClaim(
          "Prosumers pay a basic-price surcharge under the draft.",
          "291709",
          5,
          `step-${proceedingApiId}`,
        ),
      ],
      matter: [
        stepClaim(
          "The proceeding concerns grid charge reform.",
          `step-${proceedingApiId}`,
        ),
      ],
      stage: [],
      steps: [],
      documents: [],
      unresolved: [],
    },
    qualification: null,
    ...overrides,
  };
}

test("answerProceedings resolves claim IDs to verified citations, decorates URLs, and deduplicates citedSources", async () => {
  const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "How should electricity grid charges be reorganised from 2029?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSummary: async ({ sections }) => {
        const ids = sections.flatMap((section) =>
          section.claims.map((claim) => claim.id),
        );
        return {
          lead: {
            text: "A draft resolution proposes reorganising electricity grid charges from 2029.",
            claimIds: [ids[0]!, ids[0]!],
          },
          points: [
            {
              text: "Prosumers would pay a basic-price surcharge.",
              claimIds: [ids[1]!, "non-existent"],
            },
            {
              text: "Uncited claim must be dropped.",
              claimIds: ["bogus"],
            },
          ],
        };
      },
    },
  );

  assert.equal(answer.summary?.fallback, undefined);
  assert.equal(answer.summary?.gap, undefined);
  assert.equal(
    answer.summary?.lead,
    "A draft resolution proposes reorganising electricity grid charges from 2029.",
  );
  assert.deepEqual(answer.summary?.leadCitations, [
    {
      kind: "document",
      label: "Minor interpellation, p. 1",
      url: "/source/document/291709?page=1&step=step-339848",
    },
  ]);
  assert.deepEqual(answer.summary?.points, [
    {
      text: "Prosumers would pay a basic-price surcharge.",
      citations: [
        {
          kind: "document",
          label: "Minor interpellation, p. 5",
          url: "/source/document/291709?page=5&step=step-339848",
        },
      ],
    },
  ]);
  assert.deepEqual(answer.citedSources, [
    {
      kind: "document",
      label: "Minor interpellation, p. 1",
      url: "/source/document/291709?page=1&step=step-339848",
    },
    {
      kind: "document",
      label: "Minor interpellation, p. 5",
      url: "/source/document/291709?page=5&step=step-339848",
    },
    {
      kind: "step",
      label: "Proceeding step",
      url: "/source/step/step-339848",
    },
  ]);

  const decorated = decorateGroupedAnswer(answer, {
    language: "en",
    question: "How should electricity grid charges be reorganised from 2029?",
    proceedingApiIds: ["339848"],
  });
  assert.match(
    decorated.summary?.leadCitations?.[0]?.url ?? "",
    /^\/source\/document\/291709\?page=1&step=step-339848&l=en&q=.*&p=339848$/,
  );
  assert.match(
    decorated.summary?.points[0]?.citations[0]?.url ?? "",
    /^\/source\/document\/291709\?page=5&step=step-339848&l=en&q=.*&p=339848$/,
  );
  assert.match(
    decorated.citedSources?.[0]?.url ?? "",
    /^\/source\/document\/291709\?page=1&step=step-339848&l=en&q=.*&p=339848$/,
  );
});

test("answerProceedings falls back deterministically to top verified direct-answer claims on summary error or empty output", async () => {
  const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
  const failed = await answerProceedings(
    unusedClient,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSummary: async () => {
        throw new Error("summary provider offline");
      },
    },
  );

  assert.equal(failed.summary?.fallback, true);
  assert.equal(failed.summary?.leadCitations, undefined);
  assert.equal(
    failed.summary?.points[0]?.text,
    "The draft proposes reorganising grid charges from 2029.",
  );
  assert.equal(
    failed.summary?.points[0]?.citations[0]?.url,
    "/source/document/291709?page=1&step=step-339848",
  );
});

test("answerProceedings skips summary synthesis completely when every section abstains or fails", async () => {
  let summaryCalls = 0;
  const d1 = makeDossier("1");
  const d2 = makeDossier("2");

  const allAbstainOrFail = await answerProceedings(
    unusedClient,
    {
      question: "Unmatched question",
      language: "en",
      dossiers: [d1, d2],
      matched: 2,
    },
    {
      generateBrief: async ({ dossier }) => {
        if (dossier.apiId === "2") throw new RateLimitedError("busy", 1_000);
        return makeBrief("1", {
          answerConfidence: "abstain",
          claims: {
            answer: [],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        });
      },
      generateSummary: async () => {
        summaryCalls++;
        return null;
      },
    },
  );

  assert.equal(summaryCalls, 0);
  assert.equal(allAbstainOrFail.summary, undefined);
  assert.equal(allAbstainOrFail.citedSources, undefined);
});

test("answerProceedings builds condensed gap notes for mixed partial answers including retry flag", async () => {
  const d1 = makeDossier("1", {
    hasDocumentReference: true,
    hasPageEvidence: false,
  });
  const d2 = makeDossier("2", { deliberationState: null });
  const d3 = makeDossier("3");

  const answer = await answerProceedings(
    unusedClient,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [d1, d2, d3],
      matched: 3,
    },
    {
      generateBrief: async ({ dossier }) => {
        if (dossier.apiId === "3") throw new Error("provider crashed");
        if (dossier.apiId === "1") {
          return makeBrief("1", {
            answerConfidence: "partial",
            missing: ["exact tariff rates"],
          });
        }
        return makeBrief("2", {
          claims: {
            answer: [stepClaim("Committee noted grid fees.", "step-2")],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        });
      },
      generateSummary: async () => null,
    },
  );

  assert.ok(answer.summary?.gap);
  assert.equal(answer.summary?.gap?.canRetry, true);
  assert.deepEqual(answer.summary?.gap?.missingFacts, ["exact tariff rates"]);
  assert.match(answer.summary?.gap?.note ?? "", /not stored/);
  assert.match(answer.summary?.gap?.note ?? "", /deliberation stage/);
  assert.match(answer.summary?.gap?.note ?? "", /exact tariff rates/);
  assert.match(answer.summary?.gap?.note ?? "", /could not be generated/);
});

test("validateAnswerSummaryResponse drops points repeating lead verbatim and returns null if none remain", () => {
  assert.deepEqual(
    validateAnswerSummaryResponse(
      {
        lead: {
          text: "Grid charges are proposed to change from 2029.",
          claimIds: ["c1"],
        },
        points: [
          {
            text: "  grid charges are proposed to change from 2029. ",
            claimIds: ["c1"],
          },
          {
            text: "Prosumers pay a basic-price surcharge.",
            claimIds: ["c2"],
          },
        ],
      },
      ["c1", "c2"],
    ),
    {
      lead: {
        text: "Grid charges are proposed to change from 2029.",
        claimIds: ["c1"],
      },
      points: [
        {
          text: "Prosumers pay a basic-price surcharge.",
          claimIds: ["c2"],
        },
      ],
    },
  );

  assert.equal(
    validateAnswerSummaryResponse(
      {
        lead: {
          text: "Grid charges are proposed to change from 2029.",
          claimIds: ["c1"],
        },
        points: [
          {
            text: "Grid charges are proposed to change from 2029.",
            claimIds: ["c1"],
          },
        ],
      },
      ["c1"],
    ),
    null,
  );
});

test("answerProceedings enforces canonical validation on custom summaries and omits summary/citedSources when summaryMode is none", async () => {
  const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
  const longText = `${"Electricity grid charges ".repeat(20)}end.`;

  const validated = await answerProceedings(
    unusedClient,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSummary: async ({ sections }) => {
        const ids = sections.flatMap((section) =>
          section.claims.map((claim) => claim.id),
        );
        return {
          // Uncited lead should be salvaged by canonical validator when 2+ valid points exist.
          lead: { text: "Uncited lead.", claimIds: ["unknown"] },
          points: [
            { text: longText, claimIds: [ids[0]!] },
            { text: "Point 1", claimIds: [ids[0]!] },
            { text: "Point 1", claimIds: [ids[1]!] },
            { text: "Point 2", claimIds: [ids[1]!] },
            { text: "Point 3", claimIds: [ids[0]!] },
            { text: "Point 4", claimIds: [ids[1]!] },
            { text: "Point 5 (exceeds cap)", claimIds: [ids[0]!] },
          ],
        };
      },
    },
  );

  assert.equal(validated.summary?.fallback, undefined);
  assert.ok((validated.summary?.lead.length ?? 0) <= 360);
  assert.ok(validated.summary?.lead.endsWith("…"));
  // Salvaging promotes the first point to lead, leaving 4 capped distinct points.
  assert.deepEqual(
    validated.summary?.points.map((point) => point.text),
    ["Point 1", "Point 2", "Point 3", "Point 4"],
  );

  let summaryCalls = 0;
  const followUp = await answerProceedings(
    unusedClient,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSummary: async () => {
        summaryCalls++;
        return null;
      },
    },
  );
  assert.equal(summaryCalls, 0);
  assert.equal(followUp.summary, undefined);
  assert.equal(followUp.citedSources, undefined);
});

test("generateAnswerSummary bounds per-section prompt claims and prioritizes direct > context > timeline > unresolved", async () => {
  const { client } = makeMemorySummaryClient();
  const makeClaims = (prefix: string) => [
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `${prefix}-u${i}`,
      category: "unresolved" as const,
      text: `Unresolved ${i}`,
      citationUrl: `/source/step/${prefix}-u${i}`,
      citationLabel: "Step",
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `${prefix}-t${i}`,
      category: "timeline" as const,
      text: `Timeline ${i}`,
      citationUrl: `/source/step/${prefix}-t${i}`,
      citationLabel: "Step",
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `${prefix}-c${i}`,
      category: "context" as const,
      text: `Context ${i}`,
      citationUrl: `/source/step/${prefix}-c${i}`,
      citationLabel: "Step",
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `${prefix}-d${i}`,
      category: "direct" as const,
      text: `Direct ${i}`,
      citationUrl: `/source/step/${prefix}-d${i}`,
      citationLabel: "Step",
    })),
  ];

  const receivedSmall: string[][] = [];
  await generateAnswerSummary(
    client,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [makeDossier("1")],
      sections: [
        {
          proceedingApiId: "1",
          reason: "answered",
          missing: [],
          claims: makeClaims("s1"),
        },
      ],
    },
    makeSummaryProvider("bound-v1", async ({ sections }) => {
      receivedSmall.push(sections[0]!.claims.map((claim) => claim.id));
      return {
        lead: { text: "Lead", claimIds: ["s1-d0"] },
        points: [{ text: "Point", claimIds: ["s1-d1"] }],
      };
    }),
  );
  assert.deepEqual(receivedSmall[0], [
    "s1-d0",
    "s1-d1",
    "s1-d2",
    "s1-c0",
    "s1-c1",
    "s1-c2",
    "s1-t0",
    "s1-t1",
  ]);

  const receivedLarge: string[][] = [];
  const fourIds = ["1", "2", "3", "4"];
  await generateAnswerSummary(
    client,
    {
      question: "How should grid charges change across four proceedings?",
      language: "en",
      dossiers: fourIds.map((id) => makeDossier(id)),
      sections: fourIds.map((id) => ({
        proceedingApiId: id,
        reason: "answered",
        missing: [],
        claims: makeClaims(`p${id}`),
      })),
    },
    makeSummaryProvider("bound-v1", async ({ sections }) => {
      receivedLarge.push(sections[0]!.claims.map((claim) => claim.id));
      return {
        lead: { text: "Lead", claimIds: ["p1-d0"] },
        points: [{ text: "Point", claimIds: ["p1-d1"] }],
      };
    }),
  );
  assert.deepEqual(receivedLarge[0], ["p1-d0", "p1-d1", "p1-d2", "p1-c0"]);
});

test("countVisibleSectionClaims excludes claims on abstain sections", () => {
  const claim = {
    text: "Example claim.",
    citation: { kind: "step" as const, label: "Step", url: "/source/step/1" },
  };
  const proceeding = {
    apiId: "1",
    title: "Test",
    type: null,
    deliberationState: null,
    lastActivity: null,
  };
  assert.equal(
    countVisibleSectionClaims([
      {
        proceeding,
        reason: "answered",
        answer: {
          language: "en",
          status: "supported",
          shortAnswer: [claim],
          context: [claim],
          limitation: null,
        },
      },
      {
        proceeding: { ...proceeding, apiId: "2" },
        reason: "abstain",
        answer: {
          language: "en",
          status: "abstain",
          shortAnswer: [claim],
          unresolved: [claim],
          limitation: "No answer",
        },
      },
    ]),
    2,
  );
});
