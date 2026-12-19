import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type {
  AnswerSummarySectionRecord,
  Claim,
  ExplainerProvider,
  ProceedingBrief,
  SimpleSummaryProceedingRecord,
} from "../src/dip/explain/index.js";
import {
  generateSimpleSummary,
  simpleSnapshotFingerprint,
  validateSimpleSummaryResponse,
} from "../src/dip/explain/simple-summary.js";
import { summaryCacheKey } from "../src/dip/explain/summary-cache.js";
import { RateLimitedError } from "../src/jobs/index.js";
import { answerProceedings } from "../src/reader/ask.js";
import { makeDossier } from "./dossier-fixture.js";

const unusedClient = {} as PrismaClient;

function makeMemorySummaryClient(options: { failWrite?: boolean } = {}) {
  const rows = new Map<string, { kind: string; summary: unknown }>();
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
        create: { kind: string; summary: unknown };
        update: { summary: unknown };
      }) => {
        if (options.failWrite) {
          throw new Error("simulated database write failure");
        }
        const existing = rows.get(where.key);
        const entry = existing
          ? { kind: existing.kind, summary: update.summary }
          : { kind: create.kind, summary: create.summary };
        rows.set(where.key, entry);
        return { key: where.key, ...entry };
      },
    },
  } as unknown as PrismaClient;
  return { client, rows };
}

function makeSimpleProvider(
  identity: string,
  summarizeSimple: ExplainerProvider["summarizeSimple"],
): ExplainerProvider {
  return {
    identity,
    simpleSummaryIdentity: identity,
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
    summarizeSimple,
  };
}

function sampleProceedings(
  overrides: Partial<SimpleSummaryProceedingRecord> = {},
): SimpleSummaryProceedingRecord[] {
  return [
    {
      proceedingApiId: "339848",
      title: "Neuordnung der Stromnetzentgelte ab 2029",
      type: "Minor interpellation",
      deliberationState: "Answered",
      lastActivity: "2026-10-14",
      ...overrides,
    },
  ];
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
        {
          id: "c3",
          category: "context",
          text: "The Federal Government answered the parliamentary inquiry on 14 October 2026.",
          citationUrl: "/source/step/701888",
          citationLabel: "Answer",
        },
      ],
      ...overrides,
    },
  ];
}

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
    question: "How will electricity grid charges change from 2029?",
    language: "en",
    answerConfidence: "supported",
    retrievalRelevance: 0.85,
    claims: {
      answer: [
        pageClaim(
          "The draft plan reorganises grid charges from January 2029.",
          "291709",
          1,
          "701888",
        ),
      ],
      matter: [
        stepClaim(
          "The inquiry asks how household bills are affected.",
          "701888",
        ),
      ],
      stage: [],
      steps: [],
      documents: [
        pageClaim(
          "Households keep basic and usage prices under the draft.",
          "291709",
          5,
          "701888",
        ),
      ],
      unresolved: [],
    },
    missing: [],
    qualification: null,
    ...overrides,
  };
}

test("validateSimpleSummaryResponse strips unknown claim IDs, caps points at 3, deduplicates, and drops invalid statusNote cleanly", () => {
  const validated = validateSimpleSummaryResponse(
    {
      lead: {
        text: "Regulators proposed new electricity grid charges starting in 2029.",
        claimIds: ["c1", "c999", "c1"],
      },
      points: [
        {
          text: "Regulators proposed new electricity grid charges starting in 2029.",
          claimIds: ["c1"],
        },
        { text: "Uncited point should be dropped.", claimIds: ["c888"] },
        { text: "Households keep basic and usage prices.", claimIds: ["c2"] },
        { text: "Prosumers would pay a surcharge.", claimIds: ["c2", "c1"] },
        { text: "The government replied in October 2026.", claimIds: ["c3"] },
        { text: "Fourth point should be capped out.", claimIds: ["c1"] },
      ],
      statusNote: {
        text: "Hallucinated status note with bad claim ID.",
        claimIds: ["c999"],
      },
    },
    ["c1", "c2", "c3"],
  );

  assert.deepEqual(validated, {
    lead: {
      text: "Regulators proposed new electricity grid charges starting in 2029.",
      claimIds: ["c1"],
    },
    points: [
      { text: "Households keep basic and usage prices.", claimIds: ["c2"] },
      { text: "Prosumers would pay a surcharge.", claimIds: ["c2", "c1"] },
      { text: "The government replied in October 2026.", claimIds: ["c3"] },
    ],
  });
});

test("validateSimpleSummaryResponse preserves a valid statusNote and returns null when no valid points remain", () => {
  const withStatus = validateSimpleSummaryResponse(
    {
      lead: { text: "Direct answer.", claimIds: ["c1"] },
      points: [{ text: "Key finding.", claimIds: ["c2"] }],
      statusNote: {
        text: "This is a government reply to a parliamentary inquiry, not a new law.",
        claimIds: ["c3", "c999"],
      },
    },
    ["c1", "c2", "c3"],
  );

  assert.deepEqual(withStatus?.statusNote, {
    text: "This is a government reply to a parliamentary inquiry, not a new law.",
    claimIds: ["c3"],
  });

  const empty = validateSimpleSummaryResponse(
    {
      lead: { text: "Direct answer.", claimIds: ["c1"] },
      points: [{ text: "Hallucinated point.", claimIds: ["c999"] }],
    },
    ["c1"],
  );
  assert.equal(empty, null);
});

test("generateSimpleSummary caches complete outputs under kind 'simple', skips caching salvaged or transient-failure outputs, and survives cache write failure", async () => {
  const dossier = makeDossier("339848");

  // 1. Complete output persists under kind "simple".
  const { client: okClient, rows: okRows } = makeMemorySummaryClient();
  let calls = 0;
  let capturedProceedings: unknown;
  const provider = makeSimpleProvider("simple-v1", async (input) => {
    calls++;
    capturedProceedings = input.proceedings;
    return {
      lead: {
        text: "Regulators proposed new grid charges from 2029.",
        claimIds: ["c1"],
      },
      points: [
        { text: "Households keep basic and usage prices.", claimIds: ["c2"] },
      ],
      statusNote: {
        text: "This was an answered parliamentary inquiry.",
        claimIds: ["c3"],
      },
    };
  });

  const first = await generateSimpleSummary(
    okClient,
    {
      question: "How will electricity grid charges change?",
      language: "en",
      dossiers: [dossier],
      proceedings: sampleProceedings(),
      sections: sampleSections(),
    },
    provider,
  );
  const second = await generateSimpleSummary(
    okClient,
    {
      question: "  How will   electricity grid charges change? ",
      language: "en",
      dossiers: [dossier],
      proceedings: sampleProceedings(),
      sections: sampleSections(),
    },
    provider,
  );

  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.equal(okRows.size, 1);
  assert.equal([...okRows.values()][0]?.kind, "simple");
  assert.ok(Array.isArray(capturedProceedings));
  assert.equal(
    (capturedProceedings as SimpleSummaryProceedingRecord[])[0]
      ?.deliberationState,
    "Answered",
  );

  // 2. Salvaged output (uncited lead promoted from 2+ valid points) returns a result but is never cached.
  const { client: salvageClient, rows: salvageRows } =
    makeMemorySummaryClient();
  const salvaged = await generateSimpleSummary(
    salvageClient,
    {
      question: "How will electricity grid charges change?",
      language: "en",
      dossiers: [dossier],
      proceedings: sampleProceedings(),
      sections: sampleSections(),
    },
    makeSimpleProvider("simple-salvage", async () => ({
      lead: { text: "Uncited lead", claimIds: ["c999"] },
      points: [
        { text: "Promoted lead finding.", claimIds: ["c1"] },
        { text: "Second verified finding.", claimIds: ["c2"] },
      ],
    })),
  );
  assert.equal(salvaged?.lead.text, "Promoted lead finding.");
  assert.equal(salvaged?.points.length, 1);
  assert.equal(salvageRows.size, 0);

  // 3. Transient failure section is never cached.
  const { client: transientClient, rows: transientRows } =
    makeMemorySummaryClient();
  const mixed = await generateSimpleSummary(
    transientClient,
    {
      question: "How will electricity grid charges change?",
      language: "en",
      dossiers: [dossier],
      proceedings: sampleProceedings(),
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
    makeSimpleProvider("simple-mixed", async () => ({
      lead: { text: "Partial answer.", claimIds: ["c1"] },
      points: [{ text: "Verified point.", claimIds: ["c2"] }],
    })),
  );
  assert.ok(mixed);
  assert.equal(transientRows.size, 0);

  // 4. Cache write failure never discards a valid summary.
  const { client: failWriteClient } = makeMemorySummaryClient({
    failWrite: true,
  });
  const survived = await generateSimpleSummary(
    failWriteClient,
    {
      question: "How will electricity grid charges change?",
      language: "en",
      dossiers: [dossier],
      proceedings: sampleProceedings(),
      sections: sampleSections(),
    },
    makeSimpleProvider("simple-write-fail", async () => ({
      lead: { text: "Survived write error.", claimIds: ["c1"] },
      points: [{ text: "Verified point.", claimIds: ["c2"] }],
    })),
  );
  assert.equal(survived?.lead.text, "Survived write error.");
});

test("simpleSnapshotFingerprint changes when proceeding metadata, dossier versions, or brief claims change", () => {
  const dossier = makeDossier("339848");
  const base = JSON.stringify(
    simpleSnapshotFingerprint([dossier], sampleProceedings(), sampleSections()),
  );
  const changedStage = JSON.stringify(
    simpleSnapshotFingerprint(
      [dossier],
      sampleProceedings({ deliberationState: "Concluded" }),
      sampleSections(),
    ),
  );
  const changedVersion = JSON.stringify(
    simpleSnapshotFingerprint(
      [
        {
          ...dossier,
          proceedingVersionNo: (dossier.proceedingVersionNo ?? 0) + 1,
        },
      ],
      sampleProceedings(),
      sampleSections(),
    ),
  );
  assert.notEqual(base, changedStage);
  assert.notEqual(base, changedVersion);
});

test("answerProceedings in simple mode skips Section 02 answer summary, resolves verified citations, orders document sources before steps, and uses deterministic status when statusNote is absent", async () => {
  const dossier = makeDossier("339848", {
    type: "Kleine Anfrage",
    deliberationState: "Beantwortet",
    lastActivity: "2026-10-14",
  });

  let answerSummaryCalled = false;
  let simpleSummaryCalled = false;

  const answer = await answerProceedings(
    unusedClient,
    {
      question: "How will electricity grid charges change from 2029?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "simple",
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSummary: async () => {
        answerSummaryCalled = true;
        return null;
      },
      generateSimple: async () => {
        simpleSummaryCalled = true;
        return {
          lead: {
            text: "Regulators proposed reorganising electricity grid charges from 2029.",
            claimIds: ["c1"],
          },
          points: [
            {
              text: "Households would keep basic and usage prices.",
              claimIds: ["c3"],
            },
            {
              text: "The inquiry asks how household bills are affected.",
              claimIds: ["c2"],
            },
          ],
        };
      },
    },
  );

  assert.equal(answerSummaryCalled, false);
  assert.equal(simpleSummaryCalled, true);
  assert.equal(answer.summary, undefined);
  assert.ok(answer.simpleSummary);
  assert.equal(
    answer.simpleSummary.lead,
    "Regulators proposed reorganising electricity grid charges from 2029.",
  );
  assert.equal(answer.simpleSummary.leadCitations?.length, 1);
  assert.equal(answer.simpleSummary.points.length, 2);
  assert.equal(answer.simpleSummary.recordCount, 1);
  assert.equal(answer.simpleSummary.fallback, undefined);
  assert.match(answer.simpleSummary.statusLine, /Minor interpellation/i);
  assert.match(answer.simpleSummary.statusLine, /Answered/i);
  // Documents ordered before steps in footer sources strip.
  assert.ok(answer.simpleSummary.sources.length >= 2);
  assert.equal(answer.simpleSummary.sources[0]?.kind, "document");
  assert.equal(
    answer.simpleSummary.sources[answer.simpleSummary.sources.length - 1]?.kind,
    "step",
  );
  assert.deepEqual(answer.citedSources, answer.simpleSummary.sources);
});

test("answerProceedings in simple mode falls back deterministically on failure and attaches gap notes with retry on partial/mixed answers", async () => {
  const d1 = makeDossier("1", {
    type: "Gesetzentwurf",
    deliberationState: "Überwiesen",
  });
  const d2 = makeDossier("2", {
    type: "Antrag",
    deliberationState: "In der Beratung",
  });

  const answer = await answerProceedings(
    unusedClient,
    {
      question: "What are the plans to lower housing costs?",
      language: "en",
      dossiers: [d1, d2],
      matched: 2,
      summaryMode: "simple",
    },
    {
      generateBrief: async ({ dossier }) => {
        if (dossier.apiId === "2") throw new RateLimitedError("busy", 1000);
        return makeBrief("1", {
          answerConfidence: "partial",
          missing: ["2027 budget amount"],
          claims: {
            answer: [
              pageClaim(
                "The draft bill simplifies building permit rules.",
                "9001",
                1,
                "101",
              ),
            ],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        });
      },
      generateSimple: async () => {
        throw new Error("simple summary provider offline");
      },
    },
  );

  assert.ok(answer.simpleSummary);
  assert.equal(answer.simpleSummary.fallback, true);
  assert.equal(answer.simpleSummary.points.length, 1);
  assert.equal(
    answer.simpleSummary.points[0]?.text,
    "The draft bill simplifies building permit rules.",
  );
  assert.equal(answer.simpleSummary.recordCount, 2);
  assert.ok(answer.simpleSummary.statusLine.length > 0);
  assert.ok(answer.simpleSummary.gap);
  assert.equal(answer.simpleSummary.gap.canRetry, true);
  assert.match(answer.simpleSummary.gap.note, /2027 budget amount/);
});

test("answerProceedings in simple mode skips synthesis completely when every section abstains or fails", async () => {
  const d1 = makeDossier("1");
  const d2 = makeDossier("2");
  let simpleCalled = false;

  const answer = await answerProceedings(
    unusedClient,
    {
      question: "Unrelated question?",
      language: "en",
      dossiers: [d1, d2],
      matched: 2,
      summaryMode: "simple",
    },
    {
      generateBrief: async ({ dossier }) => {
        if (dossier.apiId === "2") throw new Error("provider failure");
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
          missing: [],
          qualification: "The stored evidence does not answer this question.",
        });
      },
      generateSimple: async () => {
        simpleCalled = true;
        return null;
      },
    },
  );

  assert.equal(simpleCalled, false);
  assert.equal(answer.simpleSummary, undefined);
});

test("simpleSnapshotFingerprint matches generateSimpleSummary cache key even with >120-char titles and >8 claims", async () => {
  const dossier = makeDossier("339848");
  const longTitle = `Gesetz zur umfassenden Neuordnung der Stromnetzentgelte ${"und weiterer energiewirtschaftlicher Vorschriften ".repeat(4)}`;
  assert.ok(longTitle.length > 120);
  const proceedings = sampleProceedings({ title: longTitle });
  const claims = Array.from({ length: 10 }, (_, index) => ({
    id: `c${index + 1}`,
    category: index < 2 ? ("direct" as const) : ("context" as const),
    text: `Verified finding ${index + 1}.`,
    citationUrl: `/source/document/291709?page=${index + 1}&step=701888`,
    citationLabel: `Minor interpellation, p. ${index + 1}`,
  }));
  const sections: AnswerSummarySectionRecord[] = [
    {
      proceedingApiId: "339848",
      reason: "answered",
      missing: [],
      claims,
    },
  ];
  const question = "How will electricity grid charges change?";
  const { client, rows } = makeMemorySummaryClient();
  const provider = makeSimpleProvider("simple-long-title", async () => ({
    lead: { text: "Direct lead.", claimIds: ["c1"] },
    points: [{ text: "Key finding.", claimIds: ["c2"] }],
  }));

  const generated = await generateSimpleSummary(
    client,
    { question, language: "en", dossiers: [dossier], proceedings, sections },
    provider,
  );
  assert.ok(generated);

  const expectedKey = summaryCacheKey({
    kind: "simple",
    question,
    language: "en",
    snapshot: simpleSnapshotFingerprint([dossier], proceedings, sections),
    providerIdentity: "simple-long-title",
  });
  assert.ok(rows.has(expectedKey));
});

test("answerProceedings in simple mode resolves grounded statusNote citations and covers deterministic status-line edge cases", async () => {
  const dossier = makeDossier("339848", {
    type: "Kleine Anfrage",
    deliberationState: "Beantwortet",
  });
  const grounded = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "simple",
    },
    {
      generateBrief: async () => makeBrief("339848"),
      generateSimple: async () => ({
        lead: { text: "Direct answer.", claimIds: ["c1"] },
        points: [{ text: "Key point.", claimIds: ["c2"] }],
        statusNote: {
          text: "Answered inquiry about a regulator draft.",
          claimIds: ["c1", "c999"],
        },
      }),
    },
  );
  assert.equal(
    grounded.simpleSummary?.statusLine,
    "Answered inquiry about a regulator draft.",
  );
  assert.equal(grounded.simpleSummary?.statusCitations?.length, 1);

  const typeAndDateOnly = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [
        makeDossier("339849", {
          type: "Gesetzentwurf",
          deliberationState: null,
          lastActivity: "2026-10-14",
        }),
      ],
      matched: 1,
      summaryMode: "simple",
    },
    {
      generateBrief: async () => makeBrief("339849"),
      generateSimple: async () => null,
    },
  );
  assert.match(typeAndDateOnly.simpleSummary?.statusLine ?? "", /Bill/);
  assert.match(typeAndDateOnly.simpleSummary?.statusLine ?? "", /2026/);
  assert.match(
    typeAndDateOnly.simpleSummary?.statusLine ?? "",
    /no deliberation stage recorded yet/i,
  );

  const singleUnknown = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [
        makeDossier("339850", {
          type: null,
          deliberationState: null,
          lastActivity: null,
        }),
      ],
      matched: 1,
      summaryMode: "simple",
    },
    {
      generateBrief: async () => makeBrief("339850"),
      generateSimple: async () => null,
    },
  );
  assert.match(
    singleUnknown.simpleSummary?.statusLine ?? "",
    /No deliberation stage is recorded/i,
  );

  const manyStages = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [
        makeDossier("1", { deliberationState: "Stage A" }),
        makeDossier("2", { deliberationState: "Stage B" }),
        makeDossier("3", { deliberationState: "Stage C" }),
        makeDossier("4", { deliberationState: "Stage D" }),
      ],
      matched: 4,
      summaryMode: "simple",
    },
    {
      generateBrief: async ({ dossier }) => makeBrief(dossier.apiId),
      generateSimple: async () => null,
    },
  );
  assert.match(
    manyStages.simpleSummary?.statusLine ?? "",
    /Stage A, Stage B, Stage C \(\+1\)/,
  );

  const manyTypes = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [
        makeDossier("1", { type: "Gesetzentwurf", deliberationState: null }),
        makeDossier("2", { type: "Antrag", deliberationState: null }),
      ],
      matched: 2,
      summaryMode: "simple",
    },
    {
      generateBrief: async ({ dossier }) => makeBrief(dossier.apiId),
      generateSimple: async () => null,
    },
  );
  assert.match(manyTypes.simpleSummary?.statusLine ?? "", /Covers 2/);
  assert.match(manyTypes.simpleSummary?.statusLine ?? "", /Bill, Motion/);

  const manyUnknown = await answerProceedings(
    unusedClient,
    {
      question: "How will grid charges change?",
      language: "en",
      dossiers: [
        makeDossier("1", { type: null, deliberationState: null }),
        makeDossier("2", { type: null, deliberationState: null }),
      ],
      matched: 2,
      summaryMode: "simple",
    },
    {
      generateBrief: async ({ dossier }) => makeBrief(dossier.apiId),
      generateSimple: async () => null,
    },
  );
  assert.match(
    manyUnknown.simpleSummary?.statusLine ?? "",
    /Status across 2 parliamentary proceedings: no deliberation stage/i,
  );
});
