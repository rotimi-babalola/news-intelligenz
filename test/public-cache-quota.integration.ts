import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAskPost } from "../app/api/ask/handler.js";
import { handleFollowUpPost } from "../app/api/ask/follow-up/handler.js";
import { handleSelectPost } from "../app/api/select/handler.js";
import {
  generateAnswerSummary,
  generateProceedingBrief,
  generateSimpleSummary,
} from "../src/dip/explain/index.js";
import { createEmbeddingProvider } from "../src/dip/search/embedding.js";
import { resolveQueryEmbedding } from "../src/dip/search/search.js";
import {
  authorizeReaderSession,
  getPersonalDailyQuota,
} from "../src/reader/access.js";
import { answerProceedings, selectForAnswer } from "../src/reader/ask.js";
import { groupedAnswer } from "../src/reader/grouped.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import {
  makeExplainerProvider,
  makeQueryEmbeddingStore,
  seedCachedAnswer,
  seedDossierRecord,
  unitVector,
} from "./cache-quota-fixtures.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { makeDossier } from "./dossier-fixture.js";
import { withEnv } from "./reader-test-helpers.js";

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

    await seedCachedAnswer(prisma, { dossier, question, identity, now });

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

test("public mode preserves daily quotas across cold L1 restart via Postgres query_embeddings", async (t) => {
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
    const question = "How does the cold-restart query cache work?";
    const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
    const identity = "public-cold-restart-v1";
    const provider = makeExplainerProvider(identity, () => {
      throw new Error("should not call explainer provider on cache hit");
    });

    await seedCachedAnswer(prisma, {
      dossier,
      question,
      identity,
      now,
      includeSimple: false,
    });

    const embedConfig = () => ({
      model: "restart-model",
      indexId: "restart-index",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
      format: "openai" as const,
      documentInstruction: "",
      queryInstruction: "",
    });
    const store = makeQueryEmbeddingStore(prisma);

    // Warm Postgres query_embeddings using provider 1.
    let firstEmbedCalls = 0;
    const warmProvider = createEmbeddingProvider({
      config: embedConfig,
      fetch: async () => {
        firstEmbedCalls += 1;
        return new Response(
          JSON.stringify({
            model: "restart-model",
            data: [{ index: 0, embedding: unitVector }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await warmProvider.embedText(question, "query", { store });
    assert.equal(firstEmbedCalls, 1);

    // Exhaust both public personal and global daily caps.
    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 1 },
    });
    limiter.tryClaimDaily("203.0.113.90", {
      today,
      limits: { burstLimitPerMinute: 10, dailyLimit: 1, maxConcurrent: 2 },
    });

    // Simulate process restart / separate bundle with a brand-new empty L1 provider.
    let coldEmbedCalls = 0;
    const coldProvider = createEmbeddingProvider({
      config: embedConfig,
      fetch: async () => {
        coldEmbedCalls += 1;
        throw new Error("should not call embedding provider on L2 cache hit");
      },
    });

    const headers = new Headers({
      host: "klarantwort.app",
      origin: "https://klarantwort.app",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.90",
    });

    const askRes = await handleAskPost(
      new Request("https://klarantwort.app/api/ask", {
        method: "POST",
        headers,
        body: JSON.stringify({ question, language: "en", mode: "detailed" }),
      }),
      {
        database: () => prisma,
        authorize: (db, reqHeaders, opts) =>
          authorizeReaderSession(db, reqHeaders, {
            ...opts,
            now,
            env,
            publicLimiter: limiter,
          }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await coldProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
              store,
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
          }),
      },
    );
    assert.equal(askRes.status, 200);

    const selectRes = await handleSelectPost(
      new Request("https://klarantwort.app/api/select", {
        method: "POST",
        headers,
        body: JSON.stringify({ question, language: "en" }),
      }),
      {
        database: () => prisma,
        authorize: (db, reqHeaders, opts) =>
          authorizeReaderSession(db, reqHeaders, {
            ...opts,
            now,
            env,
            publicLimiter: limiter,
          }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await coldProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
              store,
            });
            return [dossier];
          }),
      },
    );
    assert.equal(selectRes.status, 200);

    assert.equal(coldEmbedCalls, 0);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("resolveQueryEmbedding persists to Postgres query_embeddings and hits L2 after clearing global L1 provider", async (t) => {
  const prisma = await isolatedDatabase();
  const globalCache = globalThis as typeof globalThis & {
    __klarantwortEmbeddingProvider?: unknown;
  };
  const previousProvider = globalCache.__klarantwortEmbeddingProvider;
  globalCache.__klarantwortEmbeddingProvider = undefined;
  withEnv(t, {
    EMBEDDING_API_FORMAT: "openai",
    EMBEDDING_BASE_URL: "https://api.openai.com/v1",
    EMBEDDING_API_KEY: "sk-test",
    EMBEDDING_MODEL: "resolve-e2e-model",
    EMBEDDING_INDEX_ID: "resolve-e2e-index",
    EMBEDDING_QUERY_INSTRUCTION: "Retrieve relevant bills.",
  });

  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        model: "resolve-e2e-model",
        data: [{ index: 0, embedding: unitVector }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  try {
    const question = "How are municipal heat plans funded?";
    let spendCalls = 0;
    const first = await resolveQueryEmbedding(question, undefined, {
      prisma,
      beforeSpend: async () => {
        spendCalls += 1;
      },
    });
    assert.equal(fetchCalls, 1);
    assert.equal(spendCalls, 1);
    assert.deepEqual(first.embedding, unitVector);
    assert.equal(await prisma.queryEmbedding.count(), 1);

    // Clear global L1 provider to simulate a cold process restart / second bundle.
    globalCache.__klarantwortEmbeddingProvider = undefined;
    const second = await resolveQueryEmbedding(
      "  how are municipal heat plans funded? ",
      undefined,
      {
        prisma,
        beforeSpend: async () => {
          spendCalls += 1;
        },
      },
    );
    assert.equal(fetchCalls, 1, "L2 hit should skip fetch after L1 reset");
    assert.equal(
      spendCalls,
      1,
      "L2 hit should skip beforeSpend after L1 reset",
    );
    assert.deepEqual(second.embedding, unitVector);
  } finally {
    globalCache.__klarantwortEmbeddingProvider = previousProvider;
    await prisma.$disconnect();
  }
});
