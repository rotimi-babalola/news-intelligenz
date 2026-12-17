import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type { ExplainerProvider } from "../src/dip/explain/index.js";
import {
  answerSnapshotFingerprint,
  generateAnswerSummary,
  validateAnswerSummaryResponse,
  type AnswerSummarySectionRecord,
} from "../src/dip/explain/answer-summary.js";
import { makeDossier } from "./dossier-fixture.js";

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
