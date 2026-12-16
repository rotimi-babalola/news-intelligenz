import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateProceedingsSummary,
  type Dossier,
  type ExplainerProvider,
} from "../src/dip/explain/index.js";
import { proceedingsSnapshotFingerprint } from "../src/dip/explain/proceedings-summary.js";
import { summaryCacheKey } from "../src/dip/explain/summary-cache.js";
import { summarizeProceedings } from "../src/reader/ask.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { makeDossier } from "./dossier-fixture.js";

function makeProvider({
  identity,
  summarizeProceedings: summarize,
}: {
  identity: string;
  summarizeProceedings: ExplainerProvider["summarizeProceedings"];
}): ExplainerProvider {
  return {
    identity,
    proceedingsSummaryIdentity: identity,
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
