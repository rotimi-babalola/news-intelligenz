import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type {
  Claim,
  Dossier,
  ProceedingBrief,
} from "../src/dip/explain/index.js";
import { RateLimitedError } from "../src/jobs/index.js";
import { answerProceedings } from "../src/reader/ask.js";

const unusedClient = {} as PrismaClient;

const claim = (text: string, url: string): Claim => ({
  text,
  quote: text,
  citation: { kind: "step", stepId: url, url },
});

const makeDossier = (
  apiId: string,
  overrides: Partial<Dossier> = {},
): Dossier =>
  ({
    apiId,
    title: `Proceeding ${apiId}`,
    type: "Gesetzgebung",
    deliberationState: "Überwiesen",
    lastActivity: "2026-11-05",
    steps: [
      {
        apiId: `step-${apiId}`,
        label: "Antwort",
        title: "Antwort der Bundesregierung",
        documentDate: "2026-11-05",
        document: null,
      },
    ],
    evidence: [],
    hasDocumentReference: true,
    hasPageEvidence: true,
    ...overrides,
  }) as unknown as Dossier;

const makeBrief = (
  apiId: string,
  overrides: Partial<ProceedingBrief> = {},
): ProceedingBrief => ({
  proceedingApiId: apiId,
  question: "housing costs",
  language: "en",
  answerConfidence: "supported",
  retrievalRelevance: 0.9,
  missing: [],
  claims: {
    answer: [claim("Rent support rose.", `step-${apiId}`)],
    matter: [],
    stage: [claim("Referred to committee.", `step-${apiId}`)],
    steps: [],
    documents: [],
    unresolved: [],
  },
  qualification: null,
  ...overrides,
});

test("answered proceeding with processed document is supported and maps step labels", async () => {
  const dossier = makeDossier("1");
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 4,
      summaryMode: "none",
    },
    { generateBrief: async () => makeBrief("1") },
  );

  assert.equal(answer.status, "supported");
  assert.equal(answer.limitation, null);
  assert.equal(answer.matched, 4);
  assert.equal(answer.sections.length, 1);
  assert.equal(answer.sections[0]?.reason, "answered");
  assert.equal(
    answer.sections[0]?.answer.shortAnswer?.[0]?.citation.label,
    "Answer",
  );
});

test("no surviving claim abstains regardless of every other gap", async () => {
  const dossier = makeDossier("1", {
    hasDocumentReference: true,
    hasPageEvidence: false,
    deliberationState: null,
  });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () =>
        makeBrief("1", {
          answerConfidence: "abstain",
          missing: ["a", "b", "c"],
          claims: {
            answer: [],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        }),
    },
  );

  assert.equal(answer.sections[0]?.reason, "abstain");
  assert.equal(answer.sections[0]?.answer.shortAnswer, undefined);
  assert.equal(answer.status, "partial");
});

test("an unprocessed document outranks prose gaps and makes overall status partial", async () => {
  const dossier = makeDossier("1", {
    hasDocumentReference: true,
    hasPageEvidence: false,
    deliberationState: null,
  });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () =>
        makeBrief("1", {
          answerConfidence: "supported",
          missing: ["exact date", "budget"],
          claims: {
            answer: [claim("Rent support rose.", "step-1")],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        }),
    },
  );

  assert.equal(answer.sections[0]?.reason, "unprocessed_document");
  assert.equal(answer.status, "partial");
  assert.ok(answer.limitation);
});

test("a missing document reference is not treated as an unprocessed document", async () => {
  const dossier = makeDossier("1", {
    hasDocumentReference: false,
    hasPageEvidence: false,
  });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    { generateBrief: async () => makeBrief("1") },
  );

  assert.equal(answer.sections[0]?.reason, "answered");
  assert.equal(answer.status, "supported");
});

test("an undocumented stage is named when both record and brief lack it", async () => {
  const dossier = makeDossier("1", { deliberationState: null });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () =>
        makeBrief("1", {
          claims: {
            answer: [claim("Rent support rose.", "step-1")],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
        }),
    },
  );

  assert.equal(answer.sections[0]?.reason, "unknown_stage");
  assert.equal(answer.status, "partial");
});

test("a stage cited from step evidence counts even without deliberation state", async () => {
  const dossier = makeDossier("1", { deliberationState: null });
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    { generateBrief: async () => makeBrief("1") },
  );

  assert.equal(answer.sections[0]?.reason, "answered");
  assert.equal(answer.status, "supported");
});

test("missing facts outrank a generic partial answer", async () => {
  const dossier = makeDossier("1");
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () =>
        makeBrief("1", {
          answerConfidence: "partial",
          missing: ["effective date"],
        }),
    },
  );

  assert.equal(answer.sections[0]?.reason, "missing_fact");
  assert.equal(answer.status, "partial");
});

test("a partial brief without named gaps stays partial", async () => {
  const dossier = makeDossier("1");
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers: [dossier],
      matched: 1,
      summaryMode: "none",
    },
    {
      generateBrief: async () =>
        makeBrief("1", { answerConfidence: "partial" }),
    },
  );

  assert.equal(answer.sections[0]?.reason, "partial");
  assert.equal(answer.status, "partial");
});

test("failed and rate-limited briefs keep their sections and report distinct reasons", async () => {
  const dossiers = [makeDossier("1"), makeDossier("2"), makeDossier("3")];
  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers,
      matched: 3,
      summaryMode: "none",
    },
    {
      generateBrief: async ({ dossier }) => {
        if (dossier.apiId === "2")
          throw new RateLimitedError("slow down", 1_000);
        if (dossier.apiId === "3") throw new Error("provider crashed");
        return makeBrief(dossier.apiId);
      },
    },
  );

  assert.equal(answer.status, "partial");
  assert.deepEqual(
    answer.sections.map((section) => ({
      id: section.proceeding.apiId,
      reason: section.reason,
      status: section.answer.status,
    })),
    [
      { id: "1", reason: "answered", status: "supported" },
      { id: "2", reason: "provider_busy", status: "abstain" },
      { id: "3", reason: "generation_failed", status: "abstain" },
    ],
  );
});

test("brief generation caps concurrency and preserves dossier order", async () => {
  const dossiers = ["1", "2", "3", "4", "5"].map((id) => makeDossier(id));
  let inFlight = 0;
  let peak = 0;

  const answer = await answerProceedings(
    unusedClient,
    {
      question: "housing costs",
      language: "en",
      dossiers,
      matched: 5,
      summaryMode: "none",
    },
    {
      generateBrief: async ({ dossier }) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        // Earlier dossiers finish slower so order preservation is exercised.
        const delay = (6 - Number(dossier.apiId)) * 4;
        await new Promise((resolve) => setTimeout(resolve, delay));
        inFlight--;
        return makeBrief(dossier.apiId);
      },
    },
  );

  assert.equal(peak, 3);
  assert.deepEqual(
    answer.sections.map((section) => section.proceeding.apiId),
    ["1", "2", "3", "4", "5"],
  );
});
