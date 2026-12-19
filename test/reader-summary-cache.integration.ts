import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateAnswerSummary,
  generateProceedingsSummary,
  generateSimpleSummary,
  simpleSnapshotFingerprint,
  type AnswerSummarySectionRecord,
  type Dossier,
  type ExplainerProvider,
  type SimpleSummaryProceedingRecord,
} from "../src/dip/explain/index.js";
import { answerSnapshotFingerprint } from "../src/dip/explain/answer-summary.js";
import { proceedingsSnapshotFingerprint } from "../src/dip/explain/proceedings-summary.js";
import { summaryCacheKey } from "../src/dip/explain/summary-cache.js";
import { summarizeProceedings } from "../src/reader/ask.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { makeDossier } from "./dossier-fixture.js";

function makeProvider({
  identity,
  summarizeProceedings: summarize,
  summarizeAnswer,
  summarizeSimple,
}: {
  identity: string;
  summarizeProceedings?: ExplainerProvider["summarizeProceedings"];
  summarizeAnswer?: ExplainerProvider["summarizeAnswer"];
  summarizeSimple?: ExplainerProvider["summarizeSimple"];
}): ExplainerProvider {
  return {
    identity,
    proceedingsSummaryIdentity: identity,
    answerSummaryIdentity: identity,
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
    summarizeProceedings: summarize,
    summarizeAnswer,
    summarizeSimple,
  };
}

test("reader summary cache hits, invalidates on record/language/question/provider changes, coalesces concurrent requests, and never caches fallbacks", async () => {
  const prisma = await isolatedDatabase();
  try {
    const d1 = makeDossier("336979");
    const d2 = makeDossier("340178");
    const question = "How should electricity grid charges change from 2029?";
    let calls = 0;

    const providerV1 = makeProvider({
      identity: "summary-provider-v1",
      summarizeProceedings: async ({ proceedings }) => {
        calls++;
        // Small delay so concurrent callers overlap in flight.
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          lead: `Summary call #${calls}`,
          items: [
            // Include an unknown ID to verify stripped output is cached cleanly.
            {
              proceedingApiId: "unknown-999",
              topic: "Invalid",
              relevance: "Should be stripped before caching.",
            },
            ...proceedings.map((item) => ({
              proceedingApiId: item.proceedingApiId,
              topic: `Plain topic for ${item.proceedingApiId}`,
              relevance: `Relevant to grid charges (${calls}).`,
            })),
          ],
        };
      },
    });

    const runWith = (
      provider: ExplainerProvider,
      params: {
        question?: string;
        language?: "en" | "de";
        dossiers?: Dossier[];
      } = {},
    ) =>
      summarizeProceedings(
        prisma,
        {
          question: params.question ?? question,
          language: params.language ?? "en",
          dossiers: params.dossiers ?? [d1, d2],
        },
        (request) => generateProceedingsSummary(prisma, request, provider),
      );

    // 1. Concurrent identical requests coalesce into a single provider call.
    const [concurrentA, concurrentB] = await Promise.all([
      runWith(providerV1),
      runWith(providerV1, {
        question: `  ${question.replace(" ", "   ")}  `,
      }),
    ]);
    assert.equal(calls, 1);
    assert.equal(concurrentA.lead, "Summary call #1");
    assert.equal(concurrentB.lead, "Summary call #1");
    assert.deepEqual(
      concurrentA.items.map((item) => item.proceedingApiId),
      ["336979", "340178"],
    );

    // 2. Subsequent reload (even with reversed dossier input order) hits Postgres cache.
    const cachedHit = await runWith(providerV1, { dossiers: [d2, d1] });
    assert.equal(calls, 1);
    assert.equal(cachedHit.lead, "Summary call #1");
    // Reading order matches the caller's dossiers order.
    assert.deepEqual(
      cachedHit.items.map((item) => item.proceedingApiId),
      ["340178", "336979"],
    );

    // 3. Language change misses cache and stores a separate row.
    const german = await runWith(providerV1, { language: "de" });
    assert.equal(calls, 2);
    assert.equal(german.lead, "Summary call #2");
    assert.equal(german.language, "de");

    // 4. Question change misses cache.
    const diffQuestion = await runWith(providerV1, {
      question: "What plans affect renewable energy rules?",
    });
    assert.equal(calls, 3);
    assert.equal(diffQuestion.lead, "Summary call #3");

    // 5. Underlying proceeding version change invalidates cache.
    const d1Updated = makeDossier("336979", { proceedingVersionNo: 2 });
    const afterVersionBump = await runWith(providerV1, {
      dossiers: [d1Updated, d2],
    });
    assert.equal(calls, 4);
    assert.equal(afterVersionBump.lead, "Summary call #4");

    // 6. Provider / prompt identity change invalidates cache.
    const providerV2 = makeProvider({
      identity: "summary-provider-v2",
      summarizeProceedings: providerV1.summarizeProceedings,
    });
    const afterProviderBump = await runWith(providerV2);
    assert.equal(calls, 5);
    assert.equal(afterProviderBump.lead, "Summary call #5");

    // 7. Provider failure returns deterministic fallback and does NOT cache it.
    let failingCalls = 0;
    const failingProvider = makeProvider({
      identity: "summary-provider-v3",
      summarizeProceedings: async () => {
        failingCalls++;
        throw new Error("temporary provider outage");
      },
    });
    const fallbackResult = await runWith(failingProvider);
    assert.equal(failingCalls, 1);
    assert.equal(fallbackResult.fallback, true);
    assert.equal(fallbackResult.items.length, 2);

    // A healthy provider with the same identity still runs because fallback was not cached.
    let recoveredCalls = 0;
    const recoveredProvider = makeProvider({
      identity: "summary-provider-v3",
      summarizeProceedings: async ({ proceedings }) => {
        recoveredCalls++;
        return {
          lead: "Recovered summary",
          items: proceedings.map((item) => ({
            proceedingApiId: item.proceedingApiId,
            topic: `Recovered topic ${item.proceedingApiId}`,
            relevance: "Recovered relevance.",
          })),
        };
      },
    });
    const recovered = await runWith(recoveredProvider);
    assert.equal(recoveredCalls, 1);
    assert.equal(recovered.fallback, undefined);
    assert.equal(recovered.lead, "Recovered summary");

    // Verify rows persisted in reader_summaries.
    const totalRows = await prisma.readerSummary.count();
    assert.equal(totalRows, 6);

    // 8. Partial provider output returns gracefully without poisoning Postgres cache.
    let partialCalls = 0;
    const partialProvider = makeProvider({
      identity: "summary-provider-v4",
      summarizeProceedings: async ({ proceedings }) => {
        partialCalls++;
        return {
          lead: "Partial summary",
          items: [
            {
              proceedingApiId: proceedings[0]!.proceedingApiId,
              topic: "Only first proceeding",
              relevance: "Covers grid charges.",
            },
          ],
        };
      },
    });
    const partialResult = await runWith(partialProvider);
    assert.equal(partialCalls, 1);
    assert.equal(partialResult.items.length, 2);
    assert.equal(partialResult.items[0]?.topic, "Only first proceeding");
    assert.equal(partialResult.items[1]?.topicLang, "de");
    assert.equal(await prisma.readerSummary.count(), 6);

    // 9. Corrupt cached row is regenerated and healed via upsert update.
    const baseKey = summaryCacheKey({
      kind: "proceedings",
      question,
      language: "en",
      snapshot: proceedingsSnapshotFingerprint([d1, d2]),
      providerIdentity: "summary-provider-v1",
    });
    await prisma.readerSummary.update({
      where: { key: baseKey },
      data: { summary: { broken: true } },
    });
    const beforeHeal = calls;
    await runWith(providerV1);
    const afterHealFirst = calls;
    await runWith(providerV1);
    assert.equal(afterHealFirst, beforeHeal + 1);
    assert.equal(calls, afterHealFirst);
  } finally {
    await prisma.$disconnect();
  }
});

test("answer summary cache hits, coalesces, invalidates on record/brief/language/question/provider changes, and never caches failures", async () => {
  const prisma = await isolatedDatabase();
  try {
    const d1 = makeDossier("339848");
    const question = "How should electricity grid charges change from 2029?";
    const baseSections: AnswerSummarySectionRecord[] = [
      {
        proceedingApiId: "339848",
        reason: "answered",
        missing: [],
        claims: [
          {
            id: "c1",
            category: "direct",
            text: "The draft proposes reorganising electricity grid charges from 2029.",
            citationUrl: "/source/document/291709?page=1&step=701888",
            citationLabel: "Minor interpellation, p. 1",
          },
          {
            id: "c2",
            category: "direct",
            text: "Households remain on basic and usage prices while prosumers pay a surcharge.",
            citationUrl: "/source/document/291709?page=5&step=701888",
            citationLabel: "Minor interpellation, p. 5",
          },
        ],
      },
    ];
    let calls = 0;

    const providerV1 = makeProvider({
      identity: "answer-summary-v1",
      summarizeAnswer: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          lead: {
            text: `Answer lead #${calls}`,
            claimIds: ["c1", "unknown-id"],
          },
          points: [
            {
              text: "Dropped uncited bullet",
              claimIds: ["unknown-only"],
            },
            {
              text: `Answer detail #${calls}`,
              claimIds: ["c2"],
            },
          ],
        };
      },
    });

    const runWith = (
      provider: ExplainerProvider,
      params: {
        question?: string;
        language?: "en" | "de";
        dossiers?: Dossier[];
        sections?: AnswerSummarySectionRecord[];
      } = {},
    ) =>
      generateAnswerSummary(
        prisma,
        {
          question: params.question ?? question,
          language: params.language ?? "en",
          dossiers: params.dossiers ?? [d1],
          sections: params.sections ?? baseSections,
        },
        provider,
      );

    // 1. Concurrent identical requests coalesce into a single provider call.
    const [concurrentA, concurrentB] = await Promise.all([
      runWith(providerV1),
      runWith(providerV1, {
        question: `  ${question.replace(" ", "   ")}  `,
      }),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(concurrentA, {
      lead: { text: "Answer lead #1", claimIds: ["c1"] },
      points: [{ text: "Answer detail #1", claimIds: ["c2"] }],
    });
    assert.deepEqual(concurrentB, concurrentA);

    // 2. Subsequent identical request hits Postgres cache.
    const cachedHit = await runWith(providerV1);
    assert.equal(calls, 1);
    assert.deepEqual(cachedHit, concurrentA);

    // 3. Language change misses cache.
    const german = await runWith(providerV1, { language: "de" });
    assert.equal(calls, 2);
    assert.equal(german?.lead.text, "Answer lead #2");

    // 4. Question change misses cache.
    const diffQuestion = await runWith(providerV1, {
      question: "What plans affect renewable energy rules?",
    });
    assert.equal(calls, 3);
    assert.equal(diffQuestion?.lead.text, "Answer lead #3");

    // 5. Underlying proceeding version bump invalidates cache.
    const d1Updated = makeDossier("339848", { proceedingVersionNo: 2 });
    const afterRecordBump = await runWith(providerV1, {
      dossiers: [d1Updated],
    });
    assert.equal(calls, 4);
    assert.equal(afterRecordBump?.lead.text, "Answer lead #4");

    // 6. Underlying brief claim change invalidates cache.
    const updatedSections: AnswerSummarySectionRecord[] = [
      {
        ...baseSections[0]!,
        claims: [
          {
            ...baseSections[0]!.claims[0]!,
            text: "Revised verified claim from an updated brief.",
          },
          baseSections[0]!.claims[1]!,
        ],
      },
    ];
    const afterBriefBump = await runWith(providerV1, {
      sections: updatedSections,
    });
    assert.equal(calls, 5);
    assert.equal(afterBriefBump?.lead.text, "Answer lead #5");

    // 7. Provider / prompt identity change invalidates cache.
    const providerV2 = makeProvider({
      identity: "answer-summary-v2",
      summarizeAnswer: providerV1.summarizeAnswer,
    });
    const afterProviderBump = await runWith(providerV2);
    assert.equal(calls, 6);
    assert.equal(afterProviderBump?.lead.text, "Answer lead #6");

    // 8. Provider failure returns null and does NOT cache.
    const failingProvider = makeProvider({
      identity: "answer-summary-v3",
      summarizeAnswer: async () => {
        throw new Error("simulated provider error");
      },
    });
    assert.equal(await runWith(failingProvider), null);
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "answer" } }),
      6,
    );

    // 9. Mixed answer with a transient failed section returns output without caching.
    const mixedSections: AnswerSummarySectionRecord[] = [
      ...baseSections,
      {
        proceedingApiId: "340178",
        reason: "provider_busy",
        missing: [],
        transientFailure: true,
        claims: [],
      },
    ];
    const mixedResult = await runWith(providerV1, { sections: mixedSections });
    assert.ok(mixedResult);
    assert.equal(calls, 7);
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "answer" } }),
      6,
    );

    // 10. Corrupt cached row is regenerated and healed via upsert update.
    const baseKey = summaryCacheKey({
      kind: "answer",
      question,
      language: "en",
      snapshot: answerSnapshotFingerprint([d1], baseSections),
      providerIdentity: "answer-summary-v1",
    });
    await prisma.readerSummary.update({
      where: { key: baseKey },
      data: { summary: { broken: true } },
    });
    const beforeHeal = calls;
    await runWith(providerV1);
    const afterHeal = calls;
    await runWith(providerV1);
    assert.equal(afterHeal, beforeHeal + 1);
    assert.equal(calls, afterHeal);
  } finally {
    await prisma.$disconnect();
  }
});

test("simple summary cache hits, invalidates on proceeding/record/brief/language/question/provider changes, coalesces concurrent requests, and never caches fallbacks or transient mixes", async () => {
  const prisma = await isolatedDatabase();
  try {
    const d1 = makeDossier("339848");
    const question = "How should electricity grid charges change from 2029?";
    const baseProceedings: SimpleSummaryProceedingRecord[] = [
      {
        proceedingApiId: "339848",
        title: "Neuordnung der Stromnetzentgelte ab 2029",
        type: "Minor interpellation",
        deliberationState: "Answered",
        lastActivity: "2026-10-14",
      },
    ];
    const baseSections: AnswerSummarySectionRecord[] = [
      {
        proceedingApiId: "339848",
        reason: "answered",
        missing: [],
        claims: [
          {
            id: "c1",
            category: "direct",
            text: "The draft proposes reorganising electricity grid charges from 2029.",
            citationUrl: "/source/document/291709?page=1&step=701888",
            citationLabel: "Minor interpellation, p. 1",
          },
          {
            id: "c2",
            category: "context",
            text: "Households remain on basic and usage prices.",
            citationUrl: "/source/document/291709?page=5&step=701888",
            citationLabel: "Minor interpellation, p. 5",
          },
        ],
      },
    ];
    let calls = 0;

    const providerV1 = makeProvider({
      identity: "simple-summary-v1",
      summarizeSimple: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          lead: { text: `Simple lead #${calls}`, claimIds: ["c1", "bogus"] },
          points: [{ text: `Simple point #${calls}`, claimIds: ["c2"] }],
          statusNote: {
            text: `Answered inquiry #${calls}.`,
            claimIds: ["c1"],
          },
        };
      },
    });

    const runWith = (
      provider: ExplainerProvider,
      params: {
        question?: string;
        language?: "en" | "de";
        dossiers?: Dossier[];
        proceedings?: SimpleSummaryProceedingRecord[];
        sections?: AnswerSummarySectionRecord[];
      } = {},
    ) =>
      generateSimpleSummary(
        prisma,
        {
          question: params.question ?? question,
          language: params.language ?? "en",
          dossiers: params.dossiers ?? [d1],
          proceedings: params.proceedings ?? baseProceedings,
          sections: params.sections ?? baseSections,
        },
        provider,
      );

    // 1. Concurrent identical requests coalesce into one provider call.
    const [concurrentA, concurrentB] = await Promise.all([
      runWith(providerV1),
      runWith(providerV1, {
        question: `  ${question.replace(" ", "   ")}  `,
      }),
    ]);
    assert.equal(calls, 1);
    assert.equal(concurrentA?.lead.text, "Simple lead #1");
    assert.deepEqual(concurrentA?.lead.claimIds, ["c1"]);
    assert.deepEqual(concurrentA, concurrentB);

    // 2. Subsequent reload hits Postgres cache.
    const cachedHit = await runWith(providerV1);
    assert.equal(calls, 1);
    assert.equal(cachedHit?.lead.text, "Simple lead #1");
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "simple" } }),
      1,
    );

    // 3. Language change invalidates cache.
    const deSummary = await runWith(providerV1, { language: "de" });
    assert.equal(calls, 2);
    assert.equal(deSummary?.lead.text, "Simple lead #2");

    // 4. Question change invalidates cache.
    const otherQuestion = await runWith(providerV1, {
      question: "What does the inquiry say about prosumer surcharges?",
    });
    assert.equal(calls, 3);
    assert.equal(otherQuestion?.lead.text, "Simple lead #3");

    // 5. Underlying proceeding, step, and document evidence version changes invalidate cache.
    const bumpedDossier = makeDossier("339848", { proceedingVersionNo: 9 });
    const afterRecordBump = await runWith(providerV1, {
      dossiers: [bumpedDossier],
    });
    assert.equal(calls, 4);
    assert.equal(afterRecordBump?.lead.text, "Simple lead #4");

    const bumpedStepDossier = makeDossier("339848", {
      steps: [{ ...d1.steps[0]!, versionNo: d1.steps[0]!.versionNo + 1 }],
    });
    const afterStepBump = await runWith(providerV1, {
      dossiers: [bumpedStepDossier],
    });
    assert.equal(calls, 5);
    assert.equal(afterStepBump?.lead.text, "Simple lead #5");

    const bumpedDocDossier = makeDossier("339848", {
      evidence: [
        { ...d1.evidence[0]!, versionNo: d1.evidence[0]!.versionNo + 1 },
      ],
    });
    const afterDocBump = await runWith(providerV1, {
      dossiers: [bumpedDocDossier],
    });
    assert.equal(calls, 6);
    assert.equal(afterDocBump?.lead.text, "Simple lead #6");

    // 6. Localized proceeding metadata change invalidates cache.
    const afterMetaBump = await runWith(providerV1, {
      proceedings: [{ ...baseProceedings[0]!, deliberationState: "Concluded" }],
    });
    assert.equal(calls, 7);
    assert.equal(afterMetaBump?.lead.text, "Simple lead #7");

    // 7. Underlying brief claim change invalidates cache.
    const updatedSections: AnswerSummarySectionRecord[] = [
      {
        ...baseSections[0]!,
        claims: [
          {
            ...baseSections[0]!.claims[0]!,
            text: "Revised verified claim from an updated brief.",
          },
          baseSections[0]!.claims[1]!,
        ],
      },
    ];
    const afterBriefBump = await runWith(providerV1, {
      sections: updatedSections,
    });
    assert.equal(calls, 8);
    assert.equal(afterBriefBump?.lead.text, "Simple lead #8");

    // 8. Provider / prompt identity change invalidates cache.
    const providerV2 = makeProvider({
      identity: "simple-summary-v2",
      summarizeSimple: providerV1.summarizeSimple,
    });
    const afterProviderBump = await runWith(providerV2);
    assert.equal(calls, 9);
    assert.equal(afterProviderBump?.lead.text, "Simple lead #9");

    const expectedCachedCount = 9;

    // 9. Provider failure returns null and does NOT cache.
    const failingProvider = makeProvider({
      identity: "simple-summary-v3",
      summarizeSimple: async () => {
        throw new Error("simulated provider error");
      },
    });
    assert.equal(await runWith(failingProvider), null);
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "simple" } }),
      expectedCachedCount,
    );

    // 10. Salvaged output (uncited lead promoted from 2+ valid points) returns output without caching.
    const salvageProvider = makeProvider({
      identity: "simple-summary-salvage",
      summarizeSimple: async () => ({
        lead: { text: "Uncited lead", claimIds: ["bogus"] },
        points: [
          { text: "Promoted lead finding.", claimIds: ["c1"] },
          { text: "Second verified finding.", claimIds: ["c2"] },
        ],
      }),
    });
    const salvaged = await runWith(salvageProvider);
    assert.equal(salvaged?.lead.text, "Promoted lead finding.");
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "simple" } }),
      expectedCachedCount,
    );

    // 11. Mixed answers with transient failures (provider_busy and generation_failed) never cache.
    for (const reason of ["provider_busy", "generation_failed"] as const) {
      const mixedSections: AnswerSummarySectionRecord[] = [
        ...baseSections,
        {
          proceedingApiId: "340178",
          reason,
          missing: [],
          transientFailure: true,
          claims: [],
        },
      ];
      const mixedResult = await runWith(providerV1, {
        sections: mixedSections,
      });
      assert.ok(mixedResult);
    }
    assert.equal(calls, 11);
    assert.equal(
      await prisma.readerSummary.count({ where: { kind: "simple" } }),
      expectedCachedCount,
    );

    // 12. Corrupt cached row is regenerated and healed via upsert update.
    const baseKey = summaryCacheKey({
      kind: "simple",
      question,
      language: "en",
      snapshot: simpleSnapshotFingerprint([d1], baseProceedings, baseSections),
      providerIdentity: "simple-summary-v1",
    });
    await prisma.readerSummary.update({
      where: { key: baseKey },
      data: { summary: { broken: true } },
    });
    const beforeHeal = calls;
    await runWith(providerV1);
    const afterHeal = calls;
    await runWith(providerV1);
    assert.equal(afterHeal, beforeHeal + 1);
    assert.equal(calls, afterHeal);

    // 13. simpleSnapshotFingerprint normalizes long (>120-char) titles to match generateSimpleSummary.
    const longTitle = `Gesetz zur umfassenden Neuordnung der Stromnetzentgelte ${"und weiterer energiewirtschaftlicher Vorschriften ".repeat(4)}`;
    const longProceedings: SimpleSummaryProceedingRecord[] = [
      { ...baseProceedings[0]!, title: longTitle },
    ];
    await runWith(providerV1, { proceedings: longProceedings });
    const longKey = summaryCacheKey({
      kind: "simple",
      question,
      language: "en",
      snapshot: simpleSnapshotFingerprint([d1], longProceedings, baseSections),
      providerIdentity: "simple-summary-v1",
    });
    assert.ok(
      await prisma.readerSummary.findUnique({ where: { key: longKey } }),
    );
  } finally {
    await prisma.$disconnect();
  }
});
