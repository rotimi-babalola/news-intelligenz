import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAskPost } from "../app/api/ask/handler.js";
import { handleFollowUpPost } from "../app/api/ask/follow-up/handler.js";
import { handleSelectPost } from "../app/api/select/handler.js";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants.js";
import {
  generateAnswerSummary,
  generateProceedingBrief,
  generateSimpleSummary,
  type ExplainerProvider,
  type ProceedingBrief,
} from "../src/dip/explain/index.js";
import { createBriefSnapshot } from "../src/dip/explain/evidence.js";
import { saveProceedingBrief, saveReaderSummary } from "../src/dip/db/index.js";
import { answerSnapshotFingerprint } from "../src/dip/explain/answer-summary.js";
import { simpleSnapshotFingerprint } from "../src/dip/explain/simple-summary.js";
import { summaryCacheKey } from "../src/dip/explain/summary-cache.js";
import { createEmbeddingProvider } from "../src/dip/search/embedding.js";
import {
  authorizeReaderSession,
  getPersonalDailyQuota,
} from "../src/reader/access.js";
import { buildAnswerSummaryCatalog } from "../src/reader/answer-summary.js";
import { answerProceedings, selectForAnswer } from "../src/reader/ask.js";
import { groupedAnswer, toSectionInput } from "../src/reader/grouped.js";
import { buildSimpleSummaryProceedings } from "../src/reader/simple-summary.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { makeDossier } from "./dossier-fixture.js";
import { withEnv } from "./reader-test-helpers.js";

async function seedDossierRecord(
  prisma: PrismaClient,
  dossier: ReturnType<typeof makeDossier>,
  now: Date,
) {
  const procVersionNo = dossier.proceedingVersionNo ?? 1;
  await prisma.proceeding.create({
    data: {
      apiId: dossier.apiId,
      title: dossier.title ?? `Gesetz ${dossier.apiId}`,
      proceedingType: dossier.type ?? "Gesetzgebung",
      electoralTerm: 21,
      deliberationState: dossier.deliberationState,
      sourceUpdatedAt: now,
      metadata: {},
      latestVersionNo: procVersionNo,
    },
  });
  await prisma.proceedingVersion.create({
    data: {
      proceedingApiId: dossier.apiId,
      versionNo: procVersionNo,
      contentHash: `hash-${dossier.apiId}-${procVersionNo}`,
      snapshot: {},
      sourceUpdatedAt: now,
    },
  });
  for (const step of dossier.steps) {
    await prisma.proceedingStep.create({
      data: {
        apiId: step.apiId,
        proceedingApiId: dossier.apiId,
        institution: step.institution,
        stepLabel: step.label ?? "Gesetzentwurf",
        title: step.title,
        documentType: step.documentType ?? "Drucksache",
        documentDate: step.documentDate ? new Date(step.documentDate) : now,
        sourceUpdatedAt: now,
        metadata: {},
        latestVersionNo: step.versionNo,
      },
    });
    await prisma.proceedingStepVersion.create({
      data: {
        stepApiId: step.apiId,
        versionNo: step.versionNo,
        contentHash: `hash-${step.apiId}-${step.versionNo}`,
        snapshot: { text: step.text ?? "" },
        sourceUpdatedAt: now,
      },
    });
    if (step.document) {
      await prisma.documentReference.create({
        data: {
          stepApiId: step.apiId,
          proceedingApiId: dossier.apiId,
          referenceId: step.document.referenceId,
          documentNumber: step.document.number,
          pdfUrl: step.document.pdfUrl,
          metadata: {},
        },
      });
    }
  }
}

const unitVector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
  i === 0 ? 1 : 0,
);

function makeExplainerProvider(
  identity: string,
  onCall: (op: string) => void,
  override: Partial<ExplainerProvider> = {},
): ExplainerProvider {
  return {
    identity,
    answerSummaryIdentity: identity,
    simpleSummaryIdentity: identity,
    proceedingsSummaryIdentity: identity,
    generate: async () => {
      onCall("generate");
      throw new Error("should not call provider.generate on cache hit");
    },
    verify: async () => {
      onCall("verify");
      throw new Error("should not call provider.verify on cache hit");
    },
    translate: async () => {
      onCall("translate");
      return { claims: [] };
    },
    translateTerms: async () => {
      onCall("translateTerms");
      return { terms: [] };
    },
    summarizeAnswer: async () => {
      onCall("summarizeAnswer");
      return {
        lead: { text: "Fresh summary lead.", claimIds: ["c1"] },
        points: [{ text: "Fresh summary point.", claimIds: ["c1"] }],
      };
    },
    summarizeSimple: async () => {
      onCall("summarizeSimple");
      return {
        lead: { text: "Fresh simple lead.", claimIds: ["c1"] },
        points: [{ text: "Fresh simple point.", claimIds: ["c1"] }],
      };
    },
    ...override,
  };
}

function makeCachedBrief(apiId: string, question: string): ProceedingBrief {
  return {
    proceedingApiId: apiId,
    question,
    language: "en",
    answerConfidence: "supported",
    retrievalRelevance: 0.9,
    missing: [],
    claims: {
      answer: [
        {
          text: "Grid charges are proposed to change from 2029.",
          quote: "Grid charges are proposed to change from 2029.",
          citation: {
            kind: "page",
            stepId: "701888",
            referenceId: "291709",
            page: 1,
            url: "/source/document/291709?page=1&step=701888",
          },
        },
      ],
      matter: [],
      stage: [],
      steps: [],
      documents: [],
      unresolved: [],
    },
    qualification: null,
  };
}

test("public mode preserves global and personal daily quotas on full cache hits and Simple/Detailed switches", async (t) => {
  const prisma = await isolatedDatabase();
  const limiter = createPublicClientLimiter();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_GLOBAL_DAILY_LIMIT: "1",
    READER_PUBLIC_DAILY_LIMIT: "1",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10",
    READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
  };
  withEnv(t, env);

  try {
    const question = "How should electricity grid charges change from 2029?";
    const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
    const identity = "cache-hit-provider-v1";
    const providerCalls: string[] = [];
    const unexpectedCalls: string[] = [];
    const provider = makeExplainerProvider(identity, (op) =>
      providerCalls.push(op),
    );

    // Seed proceeding, step, and document reference matching makeDossier so
    // createBriefSnapshot reads the exact DB snapshot.
    await seedDossierRecord(prisma, dossier, now);
    const brief = makeCachedBrief(dossier.apiId, question);
    const snapshot = await createBriefSnapshot(prisma, dossier);
    const briefKey = snapshot.cacheKey({
      question,
      language: "en",
      providerIdentity: identity,
    });
    await saveProceedingBrief(prisma, briefKey, dossier.apiId, "en", brief);

    const base = groupedAnswer(
      "en",
      [toSectionInput({ dossier, brief }, "en")],
      1,
    );
    const { sectionRecords } = buildAnswerSummaryCatalog(base.sections);
    const firstClaimId = sectionRecords[0]?.claims[0]?.id;
    assert.ok(firstClaimId);

    const answerKey = summaryCacheKey({
      kind: "answer",
      question,
      language: "en",
      snapshot: answerSnapshotFingerprint([dossier], sectionRecords),
      providerIdentity: identity,
    });
    await saveReaderSummary(prisma, {
      key: answerKey,
      kind: "answer",
      language: "en",
      summary: {
        lead: { text: "Cached detailed lead.", claimIds: [firstClaimId] },
        points: [{ text: "Cached detailed point.", claimIds: [firstClaimId] }],
      },
    });

    const proceedings = buildSimpleSummaryProceedings(base.sections);
    const simpleKey = summaryCacheKey({
      kind: "simple",
      question,
      language: "en",
      snapshot: simpleSnapshotFingerprint(
        [dossier],
        proceedings,
        sectionRecords,
      ),
      providerIdentity: identity,
    });
    await saveReaderSummary(prisma, {
      key: simpleKey,
      kind: "simple",
      language: "en",
      summary: {
        lead: { text: "Cached simple lead.", claimIds: [firstClaimId] },
        points: [{ text: "Cached simple point.", claimIds: [firstClaimId] }],
      },
    });

    // Warm query embedding cache once.
    let embedCalls = 0;
    const embeddingProvider = createEmbeddingProvider({
      config: () => ({
        model: "test-model",
        indexId: "test-index",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        format: "openai",
        documentInstruction: "",
        queryInstruction: "",
      }),
      fetch: async () => {
        embedCalls += 1;
        return new Response(
          JSON.stringify({
            model: "test-model",
            data: [{ index: 0, embedding: unitVector }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await embeddingProvider.embedText(question, "query");
    assert.equal(embedCalls, 1);

    // Exhaust BOTH global daily cap and personal daily cap before the cache hits.
    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 1 },
    });
    limiter.tryClaimDaily("203.0.113.50", {
      today,
      limits: { burstLimitPerMinute: 10, dailyLimit: 1, maxConcurrent: 2 },
    });

    const makeAsk = (mode: "detailed" | "simple") =>
      handleAskPost(
        new Request("https://klarantwort.app/api/ask", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.50",
          },
          body: JSON.stringify({ question, language: "en", mode }),
        }),
        {
          database: () => prisma,
          authorize: (db, headers, opts) =>
            authorizeReaderSession(db, headers, {
              ...opts,
              now,
              env,
              publicLimiter: limiter,
            }),
          selectForAnswer: (client, params) =>
            selectForAnswer(client, params, async (query) => {
              await embeddingProvider.embedText(query, "query", {
                beforeSpend: params.beforeSpend,
              });
              return [dossier];
            }),
          answerProceedings: (client, params) =>
            answerProceedings(client, params, {
              generateBrief: (req) =>
                generateProceedingBrief(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
              generateSummary: (req) =>
                generateAnswerSummary(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
              generateSimple: (req) =>
                generateSimpleSummary(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
            }),
        },
      );

    // Both Detailed and Simple cache hits succeed with 0 outbound calls and 0 quota increment.
    const detailedRes = await makeAsk("detailed");
    assert.equal(detailedRes.status, 200);
    const simpleRes = await makeAsk("simple");
    assert.equal(simpleRes.status, 200);

    assert.equal(embedCalls, 1);
    assert.deepEqual(providerCalls, []);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
    assert.deepEqual(
      await getPersonalDailyQuota(
        new Headers({
          host: "klarantwort.app",
          "x-forwarded-for": "203.0.113.50",
        }),
        { mode: "public", now, env, publicLimiter: limiter },
      ),
      { remaining: 0, limit: 1 },
    );

    // /api/select also serves the cached query embedding with 0 spend when capped.
    const cachedSelect = await handleSelectPost(
      new Request("https://klarantwort.app/api/select", {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.50",
        },
        body: JSON.stringify({ question, language: "en" }),
      }),
      {
        database: () => prisma,
        authorize: (db, headers, opts) =>
          authorizeReaderSession(db, headers, {
            ...opts,
            now,
            env,
            publicLimiter: limiter,
          }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await embeddingProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
            });
            return [dossier];
          }),
      },
    );
    assert.equal(cachedSelect.status, 200);
    assert.equal(embedCalls, 1);

    // An uncached /api/select refuses with 429 and 0 embedding provider calls.
    const uncachedSelect = await handleSelectPost(
      new Request("https://klarantwort.app/api/select", {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.50",
        },
        body: JSON.stringify({
          question: "Brand new uncached question?",
          language: "en",
        }),
      }),
      {
        database: () => prisma,
        authorize: (db, headers, opts) =>
          authorizeReaderSession(db, headers, {
            ...opts,
            now,
            env,
            publicLimiter: limiter,
          }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await embeddingProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
            });
            return [dossier];
          }),
      },
    );
    assert.equal(uncachedSelect.status, 429);
    assert.equal(embedCalls, 1);

    // An uncached /api/ask refuses with 429 and 0 provider calls when capped.
    const uncachedAsk = await handleAskPost(
      new Request("https://klarantwort.app/api/ask", {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.50",
        },
        body: JSON.stringify({
          question: "Brand new uncached ask question?",
          language: "en",
          mode: "detailed",
        }),
      }),
      {
        database: () => prisma,
        authorize: (db, headers, opts) =>
          authorizeReaderSession(db, headers, {
            ...opts,
            now,
            env,
            publicLimiter: limiter,
          }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await embeddingProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
            });
            return [dossier];
          }),
        answerProceedings: async () => {
          unexpectedCalls.push("unexpected-answer");
          throw new Error("should not run");
        },
      },
    );
    assert.equal(uncachedAsk.status, 429);
    assert.equal(embedCalls, 1);
    assert.deepEqual(providerCalls, []);
    assert.deepEqual(unexpectedCalls, []);

    // Upfront concurrency cap still refuses cached requests.
    const heldLease = limiter.tryAdmit("203.0.113.50", {
      nowMs: now.getTime(),
      today,
      consume: "upfront",
      limits: { burstLimitPerMinute: 10, dailyLimit: 1, maxConcurrent: 1 },
    });
    const heldLease2 = limiter.tryAdmit("203.0.113.50", {
      nowMs: now.getTime(),
      today,
      consume: "upfront",
      limits: { burstLimitPerMinute: 10, dailyLimit: 1, maxConcurrent: 2 },
    });
    assert.equal(heldLease.allowed, true);
    assert.equal(heldLease2.allowed, true);
    const blockedCached = await makeAsk("detailed");
    assert.equal(blockedCached.status, 429);
    const blockedCachedBody = (await blockedCached.json()) as {
      error: { code: string; reason: string };
    };
    assert.equal(blockedCachedBody.error.code, "rate_limited");
    assert.equal(blockedCachedBody.error.reason, "concurrency");
    if (heldLease.allowed) heldLease.release();
    if (heldLease2.allowed) heldLease2.release();
  } finally {
    await prisma.$disconnect();
  }
});

test("public mode claims at most one global and personal slot on cache miss, before the first outbound call, and coalesces concurrent requests", async (t) => {
  const prisma = await isolatedDatabase();
  const limiter = createPublicClientLimiter();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_GLOBAL_DAILY_LIMIT: "5",
    READER_PUBLIC_DAILY_LIMIT: "5",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "20",
    READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "4",
  };
  withEnv(t, env);

  try {
    const question = "What changes for solar feed-in tariffs?";
    const dossier = makeDossier("340111", { type: "Kleine Anfrage" });
    await seedDossierRecord(prisma, dossier, now);

    let globalCountWhenFirstCallStarted = -1;
    let briefCalls = 0;
    let summaryCalls = 0;
    const provider = makeExplainerProvider("miss-provider-v1", () => {}, {
      generate: async () => {
        briefCalls += 1;
        const row = await prisma.readerUsageDay.findUnique({
          where: { day: today },
        });
        globalCountWhenFirstCallStarted = row?.questionsCount ?? 0;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return {
          claims: [
            {
              section: "answer",
              text: "Feed-in tariffs change.",
              quote:
                dossier.evidence[0]?.entity === "dokument"
                  ? dossier.evidence[0].passage
                  : "passage",
              evidenceId: "1",
            },
          ],
          missing: [],
        };
      },
      summarizeAnswer: async () => {
        summaryCalls += 1;
        return {
          lead: { text: "Solar tariffs change.", claimIds: ["c1"] },
          points: [{ text: "Solar tariffs update.", claimIds: ["c1"] }],
        };
      },
    });

    const makeMissRequest = (ip: string) =>
      handleAskPost(
        new Request("https://klarantwort.app/api/ask", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": ip,
          },
          body: JSON.stringify({ question, language: "en", mode: "detailed" }),
        }),
        {
          database: () => prisma,
          authorize: (db, headers, opts) =>
            authorizeReaderSession(db, headers, {
              ...opts,
              now,
              env,
              publicLimiter: limiter,
            }),
          selectForAnswer: async () => ({
            kind: "selected",
            matched: 1,
            dossiers: [dossier],
          }),
          answerProceedings: (client, params) =>
            answerProceedings(client, params, {
              generateBrief: (req) =>
                generateProceedingBrief(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
              generateSummary: (req) =>
                generateAnswerSummary(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
            }),
        },
      );

    // Two concurrent identical requests coalesce onto one brief generation and
    // charge ReaderUsageDay exactly once (before the provider call begins).
    const [resA, resB] = await Promise.all([
      makeMissRequest("203.0.113.60"),
      makeMissRequest("203.0.113.61"),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.equal(globalCountWhenFirstCallStarted, 1);
    assert.equal(briefCalls, 1);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
    const [quotaA, quotaB] = await Promise.all([
      getPersonalDailyQuota(
        new Headers({
          host: "klarantwort.app",
          "x-forwarded-for": "203.0.113.60",
        }),
        { mode: "public", now, env, publicLimiter: limiter },
      ),
      getPersonalDailyQuota(
        new Headers({
          host: "klarantwort.app",
          "x-forwarded-for": "203.0.113.61",
        }),
        { mode: "public", now, env, publicLimiter: limiter },
      ),
    ]);
    assert.ok(quotaA && quotaB);
    // Whichever caller reached the guarded leader slot first paid 1; the
    // coalesced sibling paid 0.
    assert.deepEqual(
      [quotaA.remaining, quotaB.remaining].sort((a, b) => a - b),
      [4, 5],
    );
    assert.equal(quotaA.limit, 5);
    assert.equal(quotaB.limit, 5);
    assert.equal(summaryCalls, 1);
  } finally {
    await prisma.$disconnect();
  }
});

test("public follow-up switch checks caps without consuming daily quota, while answer claims exactly one slot", async (t) => {
  const prisma = await isolatedDatabase();
  const limiter = createPublicClientLimiter();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_GLOBAL_DAILY_LIMIT: "1",
    READER_PUBLIC_DAILY_LIMIT: "1",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10",
    READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
  };
  withEnv(t, env);

  try {
    const pinned = makeDossier("339848", { type: "Kleine Anfrage" });
    const candidate = {
      apiId: "340999",
      title: "Mietpreisbremse",
      type: "Gesetzentwurf",
    };

    let selectChecks = 0;
    let answerCalls = 0;
    const makeFollowUp = (
      ip: string,
      question: string,
      kind: "switch" | "answer",
    ) =>
      handleFollowUpPost(
        new Request("https://klarantwort.app/api/ask/follow-up", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": ip,
          },
          body: JSON.stringify({
            question,
            language: "en",
            proceedingApiIds: [pinned.apiId],
          }),
        }),
        {
          database: () => prisma,
          authorize: (db, headers, opts) =>
            authorizeReaderSession(db, headers, {
              ...opts,
              now,
              env,
              publicLimiter: limiter,
            }),
          selectForFollowUp: async (_client, params) => {
            await params.beforeSpend?.();
            selectChecks += 1;
            if (kind === "switch") {
              return { kind: "switch", candidate };
            }
            return { kind: "answer", dossiers: [pinned], matched: 1 };
          },
          answerProceedings: async (_client, params) => {
            await params.beforeSpend?.();
            answerCalls += 1;
            return groupedAnswer("en", [], 1);
          },
          getPersonalDailyQuota: (headers, opts) =>
            getPersonalDailyQuota(headers, {
              ...opts,
              now,
              env,
              publicLimiter: limiter,
            }),
        },
      );

    // 1. Uncached switch runs check-only and consumes 0 global and 0 personal slots.
    const switchRes = await makeFollowUp(
      "203.0.113.70",
      "What about rent caps?",
      "switch",
    );
    assert.equal(switchRes.status, 200);
    assert.equal(((await switchRes.json()) as { kind: string }).kind, "switch");
    assert.equal(selectChecks, 1);
    assert.equal(answerCalls, 0);
    assert.equal(await prisma.readerUsageDay.count(), 0);
    assert.deepEqual(
      await getPersonalDailyQuota(
        new Headers({
          host: "klarantwort.app",
          "x-forwarded-for": "203.0.113.70",
        }),
        { mode: "public", now, env, publicLimiter: limiter },
      ),
      { remaining: 1, limit: 1 },
    );

    // 2. Uncached answer consumes exactly 1 global and 1 personal slot.
    const answerRes = await makeFollowUp(
      "203.0.113.70",
      "When does this take effect?",
      "answer",
    );
    assert.equal(answerRes.status, 200);
    const answerBody = (await answerRes.json()) as {
      kind: string;
      personalQuota?: { remaining: number; limit: number };
    };
    assert.equal(answerBody.kind, "answer");
    assert.deepEqual(answerBody.personalQuota, { remaining: 0, limit: 1 });
    assert.equal(answerCalls, 1);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );

    // 3. Once capped, a switch check refuses with 429 before provider work.
    const selectBeforeCapped = selectChecks;
    const cappedSwitch = await makeFollowUp(
      "203.0.113.70",
      "Another unrelated question?",
      "switch",
    );
    assert.equal(cappedSwitch.status, 429);
    assert.equal(selectChecks, selectBeforeCapped);
  } finally {
    await prisma.$disconnect();
  }
});
