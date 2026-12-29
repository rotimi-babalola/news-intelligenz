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
import {
  authorizeReaderSession,
  checkReaderPageAccess,
  getPersonalDailyQuota,
} from "../src/reader/access.js";
import { READER_INVITE_COOKIE } from "../src/reader/access-policy.js";
import { answerProceedings, selectForAnswer } from "../src/reader/ask.js";
import { groupedAnswer } from "../src/reader/grouped.js";
import {
  issueReaderInvite,
  revokeReaderInvite,
} from "../src/reader/invites.js";
import { ReaderSpendRefusedError } from "../src/reader/spend-guard.js";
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

test("invite mode preserves personal and global daily quotas on full cache hits across API and page flows", async (t) => {
  const prisma = await isolatedDatabase();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "invite",
    READER_GLOBAL_DAILY_LIMIT: "1",
    READER_DEFAULT_DAILY_LIMIT: "1",
    READER_BURST_LIMIT_PER_MINUTE: "20",
  };
  withEnv(t, env);

  try {
    const invite = await issueReaderInvite(prisma, "Cache tester", {
      dailyLimit: 1,
    });
    const question = "How should electricity grid charges change in 2029?";
    const dossier = makeDossier("339848", { type: "Kleine Anfrage" });
    const identity = "invite-cache-hit-v1";
    const providerCalls: string[] = [];
    const provider = makeExplainerProvider(identity, (op) =>
      providerCalls.push(op),
    );

    await seedCachedAnswer(prisma, { dossier, question, identity, now });

    let embedCalls = 0;
    const embeddingProvider = createEmbeddingProvider({
      config: () => ({
        model: "test-model",
        indexId: "invite-test-index",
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
    const store = makeQueryEmbeddingStore(prisma);
    await embeddingProvider.embedText(question, "query", { store });
    assert.equal(embedCalls, 1);

    // Exhaust both personal invite cap and global daily cap before cache hits.
    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 1 },
    });
    await prisma.readerInvite.update({
      where: { id: invite.id },
      data: { usageDay: today, questionsToday: 1 },
    });

    const headers = new Headers({
      host: "klarantwort.app",
      origin: "https://klarantwort.app",
      "content-type": "application/json",
      cookie: `${READER_INVITE_COOKIE}=${invite.token}`,
    });

    for (const mode of ["detailed", "simple"] as const) {
      const res = await handleAskPost(
        new Request("https://klarantwort.app/api/ask", {
          method: "POST",
          headers,
          body: JSON.stringify({ question, language: "en", mode }),
        }),
        {
          database: () => prisma,
          authorize: (db, reqHeaders, opts) =>
            authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
          selectForAnswer: (client, params) =>
            selectForAnswer(client, params, async (query) => {
              await embeddingProvider.embedText(query, "query", {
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
              generateSimple: (req) =>
                generateSimpleSummary(client, req, provider, {
                  beforeSpend: params.beforeSpend,
                }),
            }),
        },
      );
      assert.equal(res.status, 200);
    }

    const selectRes = await handleSelectPost(
      new Request("https://klarantwort.app/api/select", {
        method: "POST",
        headers,
        body: JSON.stringify({ question, language: "en" }),
      }),
      {
        database: () => prisma,
        authorize: (db, reqHeaders, opts) =>
          authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
        selectForAnswer: (client, params) =>
          selectForAnswer(client, params, async (query) => {
            await embeddingProvider.embedText(query, "query", {
              beforeSpend: params.beforeSpend,
              store,
            });
            return [dossier];
          }),
      },
    );
    assert.equal(selectRes.status, 200);

    // /ask page access flow uses prismaProvider directly (no ephemeral prisma returned).
    const pageAccess = await checkReaderPageAccess(headers, {
      consume: "question",
      lazySpend: true,
      prismaProvider: () => prisma,
    });
    assert.equal(pageAccess.status, "allowed");
    assert.equal(pageAccess.prisma, undefined);
    assert.ok(pageAccess.spendGuard);
    const selected = await selectForAnswer(
      prisma,
      {
        question,
        language: "en",
        beforeSpend: pageAccess.spendGuard.claim,
      },
      async (query) => {
        await embeddingProvider.embedText(query, "query", {
          beforeSpend: pageAccess.spendGuard?.claim,
          store,
        });
        return [dossier];
      },
    );
    assert.equal(selected.kind, "selected");
    await answerProceedings(
      prisma,
      {
        question,
        language: "en",
        dossiers: selected.dossiers,
        matched: selected.matched,
        summaryMode: "detailed",
        beforeSpend: pageAccess.spendGuard.claim,
      },
      {
        generateBrief: (req) =>
          generateProceedingBrief(prisma, req, provider, {
            beforeSpend: pageAccess.spendGuard?.claim,
          }),
        generateSummary: (req) =>
          generateAnswerSummary(prisma, req, provider, {
            beforeSpend: pageAccess.spendGuard?.claim,
          }),
      },
    );
    assert.equal(pageAccess.spendGuard.didSpend(), false);

    assert.equal(embedCalls, 1);
    assert.deepEqual(providerCalls, []);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
    assert.equal(
      (
        await prisma.readerInvite.findUniqueOrThrow({
          where: { id: invite.id },
        })
      ).questionsToday,
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("invite mode coalesces concurrent misses, rolls back on global cap, and guards checkReaderPageAccess lifecycle", async (t) => {
  const prisma = await isolatedDatabase();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "invite",
    READER_GLOBAL_DAILY_LIMIT: "5",
    READER_DEFAULT_DAILY_LIMIT: "5",
    READER_BURST_LIMIT_PER_MINUTE: "20",
  };
  withEnv(t, env);

  try {
    const inviteA = await issueReaderInvite(prisma, "Invite A", {
      dailyLimit: 5,
    });
    const inviteB = await issueReaderInvite(prisma, "Invite B", {
      dailyLimit: 5,
    });
    const question = "What changes for district heating pricing?";
    const dossier = makeDossier("340222", { type: "Kleine Anfrage" });
    await seedDossierRecord(prisma, dossier, now);

    let globalCountWhenStarted = -1;
    let briefCalls = 0;
    const provider = makeExplainerProvider("invite-miss-v1", () => {}, {
      generate: async () => {
        briefCalls += 1;
        const row = await prisma.readerUsageDay.findUnique({
          where: { day: today },
        });
        globalCountWhenStarted = row?.questionsCount ?? 0;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return {
          claims: [
            {
              section: "answer",
              text: "District heating pricing changes.",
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
      summarizeAnswer: async () => ({
        lead: { text: "Heating prices change.", claimIds: ["c1"] },
        points: [{ text: "District heating updates.", claimIds: ["c1"] }],
      }),
    });

    const makeMiss = (token: string) =>
      handleAskPost(
        new Request("https://klarantwort.app/api/ask", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            cookie: `${READER_INVITE_COOKIE}=${token}`,
          },
          body: JSON.stringify({ question, language: "en", mode: "detailed" }),
        }),
        {
          database: () => prisma,
          authorize: (db, reqHeaders, opts) =>
            authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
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

    const [resA, resB] = await Promise.all([
      makeMiss(inviteA.token),
      makeMiss(inviteB.token),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.equal(briefCalls, 1);
    assert.equal(globalCountWhenStarted, 1);
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
    const [rowA, rowB] = await Promise.all([
      prisma.readerInvite.findUniqueOrThrow({ where: { id: inviteA.id } }),
      prisma.readerInvite.findUniqueOrThrow({ where: { id: inviteB.id } }),
    ]);
    assert.deepEqual(
      [rowA.questionsToday, rowB.questionsToday].sort((a, b) => a - b),
      [0, 1],
    );

    // Global cap refusal leaves invite.questionsToday unchanged (atomic rollback).
    const cappedEnv = { ...env, READER_GLOBAL_DAILY_LIMIT: "1" };
    const cappedInvite = await issueReaderInvite(prisma, "Global capped", {
      dailyLimit: 5,
    });
    const cappedAuth = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "klarantwort.app",
        cookie: `${READER_INVITE_COOKIE}=${cappedInvite.token}`,
      }),
      { consume: "question", lazySpend: true, now, env: cappedEnv },
    );
    assert.equal(cappedAuth.status, "allowed");
    assert.ok(cappedAuth.spendGuard);
    await assert.rejects(
      () => cappedAuth.spendGuard!.claim(),
      (cause: unknown) =>
        cause instanceof ReaderSpendRefusedError &&
        cause.decision.status === "rate_limited" &&
        cause.decision.reason === "capacity",
    );
    assert.equal(cappedAuth.spendGuard.didSpend(), false);
    assert.equal(
      (
        await prisma.readerInvite.findUniqueOrThrow({
          where: { id: cappedInvite.id },
        })
      ).questionsToday,
      0,
    );

    // Calling checkReaderPageAccess with lazySpend and no prisma/prismaProvider fails fast.
    await assert.rejects(
      () =>
        checkReaderPageAccess(
          new Headers({
            host: "klarantwort.app",
            cookie: `${READER_INVITE_COOKIE}=${inviteA.token}`,
          }),
          { consume: "question", lazySpend: true },
        ),
      /requires prisma or prismaProvider/,
    );

    // Passing prismaProvider works across upfront auth and lazy spend without returning an owned client.
    const pageInvite = await issueReaderInvite(prisma, "Page lifetime", {
      dailyLimit: 2,
    });
    const pageAccess = await checkReaderPageAccess(
      new Headers({
        host: "klarantwort.app",
        cookie: `${READER_INVITE_COOKIE}=${pageInvite.token}`,
      }),
      {
        consume: "question",
        lazySpend: true,
        prismaProvider: () => prisma,
      },
    );
    assert.equal(pageAccess.status, "allowed");
    assert.equal(pageAccess.prisma, undefined);
    assert.ok(pageAccess.spendGuard);
    await pageAccess.spendGuard.claim();
    assert.equal(pageAccess.spendGuard.didSpend(), true);
    assert.equal(
      (
        await prisma.readerInvite.findUniqueOrThrow({
          where: { id: pageInvite.id },
        })
      ).questionsToday,
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("invite mode follow-up switch checks caps without spending, cached follow-up spends 0, uncached spends 1", async (t) => {
  const prisma = await isolatedDatabase();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const env = {
    READER_ACCESS_MODE: "invite",
    READER_GLOBAL_DAILY_LIMIT: "1",
    READER_DEFAULT_DAILY_LIMIT: "1",
    READER_BURST_LIMIT_PER_MINUTE: "20",
  };
  withEnv(t, env);

  try {
    const invite = await issueReaderInvite(prisma, "Follow-up tester", {
      dailyLimit: 1,
    });
    const pinned = makeDossier("339848", { type: "Kleine Anfrage" });
    const candidate = {
      apiId: "340999",
      title: "Mietpreisbremse",
      type: "Gesetzentwurf",
    };

    const makeFollowUp = (
      question: string,
      kind: "switch" | "cached_answer" | "uncached_answer",
    ) =>
      handleFollowUpPost(
        new Request("https://klarantwort.app/api/ask/follow-up", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            cookie: `${READER_INVITE_COOKIE}=${invite.token}`,
          },
          body: JSON.stringify({
            question,
            language: "en",
            proceedingApiIds: [pinned.apiId],
          }),
        }),
        {
          database: () => prisma,
          authorize: (db, reqHeaders, opts) =>
            authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
          selectForFollowUp: async (_client, params) => {
            if (kind !== "cached_answer") {
              await params.beforeSpend?.();
            }
            if (kind === "switch") {
              return { kind: "switch", candidate };
            }
            return { kind: "answer", dossiers: [pinned], matched: 1 };
          },
          answerProceedings: async (_client, params) => {
            if (kind === "uncached_answer") {
              await params.beforeSpend?.();
            }
            return groupedAnswer("en", [], 1);
          },
          getPersonalDailyQuota: (reqHeaders, opts) =>
            getPersonalDailyQuota(reqHeaders, { ...opts, now, env }),
        },
      );

    // 1. Switch spends 0.
    const switchRes = await makeFollowUp("What about rent caps?", "switch");
    assert.equal(switchRes.status, 200);
    assert.equal(await prisma.readerUsageDay.count(), 0);
    assert.equal(
      (
        await prisma.readerInvite.findUniqueOrThrow({
          where: { id: invite.id },
        })
      ).questionsToday,
      0,
    );

    // 2. Cached follow-up spends 0.
    const cachedRes = await makeFollowUp("Cached follow-up?", "cached_answer");
    assert.equal(cachedRes.status, 200);
    const cachedBody = (await cachedRes.json()) as {
      personalQuota?: { remaining: number; limit: number };
    };
    assert.deepEqual(cachedBody.personalQuota, { remaining: 1, limit: 1 });
    assert.equal(await prisma.readerUsageDay.count(), 0);

    // 3. Uncached follow-up spends 1.
    const uncachedRes = await makeFollowUp(
      "Uncached follow-up?",
      "uncached_answer",
    );
    assert.equal(uncachedRes.status, 200);
    const uncachedBody = (await uncachedRes.json()) as {
      personalQuota?: { remaining: number; limit: number };
    };
    assert.deepEqual(uncachedBody.personalQuota, { remaining: 0, limit: 1 });
    assert.equal(
      (await prisma.readerUsageDay.findUniqueOrThrow({ where: { day: today } }))
        .questionsCount,
      1,
    );
    assert.equal(
      (
        await prisma.readerInvite.findUniqueOrThrow({
          where: { id: invite.id },
        })
      ).questionsToday,
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("invite mode spendGuard.check refuses exhausted personal and global caps with 429 on /api/select and follow-up switch", async (t) => {
  const prisma = await isolatedDatabase();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const today = "2026-12-29";
  const baseEnv = {
    READER_ACCESS_MODE: "invite",
    READER_GLOBAL_DAILY_LIMIT: "5",
    READER_DEFAULT_DAILY_LIMIT: "1",
    READER_BURST_LIMIT_PER_MINUTE: "20",
  };
  withEnv(t, baseEnv);

  try {
    const personalCapped = await issueReaderInvite(prisma, "Personal capped", {
      dailyLimit: 1,
    });
    await prisma.readerInvite.update({
      where: { id: personalCapped.id },
      data: { usageDay: today, questionsToday: 1 },
    });

    const globalOpen = await issueReaderInvite(prisma, "Global capped", {
      dailyLimit: 5,
    });
    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 5 },
    });

    const assertCheckRefused = async (
      token: string,
      expectedReason: "personal_daily" | "capacity",
    ) => {
      const headers = {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        cookie: `${READER_INVITE_COOKIE}=${token}`,
      };
      const selectRes = await handleSelectPost(
        new Request("https://klarantwort.app/api/select", {
          method: "POST",
          headers,
          body: JSON.stringify({ question: "Uncached?", language: "en" }),
        }),
        {
          database: () => prisma,
          authorize: (db, reqHeaders, opts) =>
            authorizeReaderSession(db, reqHeaders, {
              ...opts,
              now,
              env: baseEnv,
            }),
          selectForAnswer: async (_client, params) => {
            await params.beforeSpend?.();
            throw new Error("should not reach select provider call");
          },
        },
      );
      assert.equal(selectRes.status, 429);
      const selectBody = (await selectRes.json()) as {
        error: { code: string; reason: string };
      };
      assert.equal(selectBody.error.code, "rate_limited");
      assert.equal(selectBody.error.reason, expectedReason);

      const switchRes = await handleFollowUpPost(
        new Request("https://klarantwort.app/api/ask/follow-up", {
          method: "POST",
          headers,
          body: JSON.stringify({
            question: "Uncached switch?",
            language: "en",
            proceedingApiIds: ["339848"],
          }),
        }),
        {
          database: () => prisma,
          authorize: (db, reqHeaders, opts) =>
            authorizeReaderSession(db, reqHeaders, {
              ...opts,
              now,
              env: baseEnv,
            }),
          selectForFollowUp: async (_client, params) => {
            await params.beforeSpend?.();
            throw new Error("should not reach follow-up provider call");
          },
          answerProceedings: async () => {
            throw new Error("should not answer");
          },
          getPersonalDailyQuota: async () => null,
        },
      );
      assert.equal(switchRes.status, 429);
      const switchBody = (await switchRes.json()) as {
        error: { code: string; reason: string };
      };
      assert.equal(switchBody.error.code, "rate_limited");
      assert.equal(switchBody.error.reason, expectedReason);
    };

    await assertCheckRefused(personalCapped.token, "personal_daily");
    await assertCheckRefused(globalOpen.token, "capacity");
  } finally {
    await prisma.$disconnect();
  }
});

test("mid-request invite revocation returns HTTP 401 unauthorized on /api/ask claim and /api/select check", async (t) => {
  const prisma = await isolatedDatabase();
  const now = new Date("2026-12-29T09:00:00.000Z");
  const env = {
    READER_ACCESS_MODE: "invite",
    READER_GLOBAL_DAILY_LIMIT: "5",
    READER_DEFAULT_DAILY_LIMIT: "5",
    READER_BURST_LIMIT_PER_MINUTE: "20",
  };
  withEnv(t, env);

  try {
    const askInvite = await issueReaderInvite(prisma, "Revoked mid-ask", {
      dailyLimit: 5,
    });
    const askRes = await handleAskPost(
      new Request("https://klarantwort.app/api/ask", {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          cookie: `${READER_INVITE_COOKIE}=${askInvite.token}`,
        },
        body: JSON.stringify({
          question: "Question after revocation?",
          language: "en",
        }),
      }),
      {
        database: () => prisma,
        authorize: (db, reqHeaders, opts) =>
          authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
        selectForAnswer: async (client, params) => {
          await revokeReaderInvite(client, askInvite.id);
          await params.beforeSpend?.();
          throw new Error("should not continue after revocation");
        },
        answerProceedings: async () => {
          throw new Error("should not answer revoked invite");
        },
      },
    );
    assert.equal(askRes.status, 401);
    const askBody = (await askRes.json()) as { error: { code: string } };
    assert.equal(askBody.error.code, "unauthorized");

    const selectInvite = await issueReaderInvite(prisma, "Revoked mid-select", {
      dailyLimit: 5,
    });
    const selectRes = await handleSelectPost(
      new Request("https://klarantwort.app/api/select", {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          cookie: `${READER_INVITE_COOKIE}=${selectInvite.token}`,
        },
        body: JSON.stringify({
          question: "Select after revocation?",
          language: "en",
        }),
      }),
      {
        database: () => prisma,
        authorize: (db, reqHeaders, opts) =>
          authorizeReaderSession(db, reqHeaders, { ...opts, now, env }),
        selectForAnswer: async (client, params) => {
          await revokeReaderInvite(client, selectInvite.id);
          await params.beforeSpend?.();
          throw new Error("should not continue after revocation");
        },
      },
    );
    assert.equal(selectRes.status, 401);
    const selectBody = (await selectRes.json()) as { error: { code: string } };
    assert.equal(selectBody.error.code, "unauthorized");
  } finally {
    await prisma.$disconnect();
  }
});
