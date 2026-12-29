import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as followUpPost } from "../app/api/ask/follow-up/route.js";
import { handleAskPost } from "../app/api/ask/handler.js";
import { POST as selectPost } from "../app/api/select/route.js";
import { database } from "../src/db.js";
import {
  authorizeReaderSession,
  checkReaderPageAccess,
  getPersonalDailyQuota,
} from "../src/reader/access.js";
import { READER_INVITE_COOKIE } from "../src/reader/access-policy.js";
import {
  issueReaderInvite,
  revokeReaderInvite,
} from "../src/reader/invites.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { withEnv } from "./reader-test-helpers.js";

const BASE_ENV = {
  READER_GLOBAL_DAILY_LIMIT: "3",
  READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "2",
  READER_PUBLIC_DAILY_LIMIT: "20",
  READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
};

async function assertOpaqueCapacity429(response: Response, label: string) {
  assert.equal(response.status, 429, label);
  const bodyText = await response.text();
  const parsed = JSON.parse(bodyText) as {
    error: { code: string; reason: string; message: string };
  };
  assert.equal(parsed.error.code, "rate_limited", label);
  assert.equal(parsed.error.reason, "capacity", label);
  assert.doesNotMatch(bodyText, /preview|vorschau|global/i, label);
  assert.doesNotMatch(bodyText, /\d/, label);
  for (const [name, value] of response.headers.entries()) {
    assert.doesNotMatch(
      `${name}: ${value}`,
      /limit|remaining|quota|usage|questions.?count/i,
      `${label} header ${name}`,
    );
  }
}

test("public mode honors kill switch, non-spending checks, and per-client burst/concurrency limits before DB writes", async () => {
  const prisma = await isolatedDatabase();
  try {
    const publicHeaders = new Headers({ host: "klarantwort.app" });
    const day1 = new Date("2026-12-20T12:00:00.000Z");
    const publicLimiter = createPublicClientLimiter();

    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "question",
        mode: "disabled",
        now: day1,
        env: BASE_ENV,
        publicLimiter,
      }),
      { status: "service_paused" },
    );
    assert.equal(await prisma.readerUsageDay.count(), 0);

    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "none",
        mode: "public",
        now: day1,
        env: BASE_ENV,
        publicLimiter,
      }),
      { status: "allowed", inviteId: null },
    );
    const burstCheck = await authorizeReaderSession(prisma, publicHeaders, {
      consume: "burst",
      mode: "public",
      now: day1,
      env: BASE_ENV,
      publicLimiter,
    });
    assert.equal(burstCheck.status, "allowed");
    if (burstCheck.status === "allowed") burstCheck.release?.();
    assert.equal(await prisma.readerUsageDay.count(), 0);

    const burstClientA = new Headers({
      host: "klarantwort.app",
      "x-real-ip": "203.0.113.10",
    });
    const burstClientB = new Headers({
      host: "klarantwort.app",
      "x-real-ip": "203.0.113.11",
    });
    const burstLimiter = createPublicClientLimiter();

    const a1 = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: day1,
      env: BASE_ENV,
      publicLimiter: burstLimiter,
    });
    assert.equal(a1.status, "allowed");
    if (a1.status === "allowed") a1.release?.();

    const a2 = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: day1,
      env: BASE_ENV,
      publicLimiter: burstLimiter,
    });
    assert.equal(a2.status, "allowed");
    if (a2.status === "allowed") a2.release?.();

    assert.deepEqual(
      await authorizeReaderSession(prisma, burstClientA, {
        consume: "burst",
        mode: "public",
        now: day1,
        env: BASE_ENV,
        publicLimiter: burstLimiter,
      }),
      {
        status: "rate_limited",
        scope: "public_burst",
        reason: "burst",
        retryAfterSeconds: 60,
      },
    );

    const b1 = await authorizeReaderSession(prisma, burstClientB, {
      consume: "burst",
      mode: "public",
      now: day1,
      env: BASE_ENV,
      publicLimiter: burstLimiter,
    });
    assert.equal(b1.status, "allowed");
    if (b1.status === "allowed") b1.release?.();

    const a3 = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: new Date(day1.getTime() + 60_000),
      env: BASE_ENV,
      publicLimiter: burstLimiter,
    });
    assert.equal(a3.status, "allowed");
    if (a3.status === "allowed") a3.release?.();
    assert.equal(await prisma.readerUsageDay.count(), 0);

    const concLimiter = createPublicClientLimiter();
    const concEnv = {
      ...BASE_ENV,
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
      READER_PUBLIC_DAILY_LIMIT: "1",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10",
    };
    const held = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: day1,
      env: concEnv,
      publicLimiter: concLimiter,
    });
    assert.equal(held.status, "allowed");
    assert.deepEqual(
      await authorizeReaderSession(prisma, burstClientA, {
        consume: "question",
        mode: "public",
        now: day1,
        env: concEnv,
        publicLimiter: concLimiter,
      }),
      {
        status: "rate_limited",
        scope: "public_concurrency",
        reason: "concurrency",
        retryAfterSeconds: 5,
      },
    );
    if (held.status === "allowed") held.release?.();
    assert.equal(await prisma.readerUsageDay.count(), 0);
  } finally {
    await prisma.$disconnect();
  }
});

test("public mode enforces atomic ReaderUsageDay cap across concurrent clients, refunds rejected personal daily counts, and rolls over at UTC midnight", async () => {
  const prisma = await isolatedDatabase();
  try {
    const publicHeaders = new Headers({ host: "klarantwort.app" });
    const day1 = new Date("2026-12-20T12:00:00.000Z");
    const raceLimiter = createPublicClientLimiter();
    const raceHeaders = Array.from(
      { length: 8 },
      (_, i) =>
        new Headers({
          host: "klarantwort.app",
          "x-forwarded-for": `198.51.100.${i + 1}`,
        }),
    );

    const race = await Promise.all(
      raceHeaders.map((headers) =>
        authorizeReaderSession(prisma, headers, {
          consume: "question",
          mode: "public",
          now: day1,
          env: BASE_ENV,
          publicLimiter: raceLimiter,
        }),
      ),
    );
    for (const decision of race) {
      if (decision.status === "allowed") decision.release?.();
    }
    assert.equal(
      race.filter((d) => d.status === "allowed" && d.inviteId === null).length,
      3,
    );
    assert.equal(
      race.filter(
        (d) =>
          d.status === "rate_limited" &&
          d.scope === "global_daily" &&
          d.reason === "capacity",
      ).length,
      5,
    );

    const refundedClients = race
      .map((decision, idx) => ({ decision, headers: raceHeaders[idx]! }))
      .filter(({ decision }) => decision.status === "rate_limited");
    for (const { headers } of refundedClients) {
      const quota = await getPersonalDailyQuota(headers, {
        mode: "public",
        now: day1,
        env: BASE_ENV,
        publicLimiter: raceLimiter,
      });
      assert.deepEqual(quota, { remaining: 20, limit: 20 });
    }

    assert.equal(
      (
        await prisma.readerUsageDay.findUniqueOrThrow({
          where: { day: "2026-12-20" },
        })
      ).questionsCount,
      3,
    );

    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "question",
        mode: "public",
        now: day1,
        env: BASE_ENV,
        publicLimiter: raceLimiter,
      }),
      { status: "rate_limited", scope: "global_daily", reason: "capacity" },
    );
    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "burst",
        mode: "public",
        now: day1,
        env: BASE_ENV,
        publicLimiter: raceLimiter,
      }),
      { status: "rate_limited", scope: "global_daily", reason: "capacity" },
    );

    const day2 = new Date("2026-12-21T00:00:01.000Z");
    const day2Allowed = await authorizeReaderSession(prisma, publicHeaders, {
      consume: "question",
      mode: "public",
      now: day2,
      env: BASE_ENV,
      publicLimiter: raceLimiter,
    });
    assert.equal(day2Allowed.status, "allowed");
    if (day2Allowed.status === "allowed") day2Allowed.release?.();
    assert.equal(
      (
        await prisma.readerUsageDay.findUniqueOrThrow({
          where: { day: "2026-12-20" },
        })
      ).questionsCount,
      3,
    );
    assert.equal(
      (
        await prisma.readerUsageDay.findUniqueOrThrow({
          where: { day: "2026-12-21" },
        })
      ).questionsCount,
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("public API routes emit opaque capacity 429s without running selection/generation, and checkReaderPageAccess detects active invite cookies", async (t) => {
  const prisma = await isolatedDatabase();
  withEnv(t, {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_GLOBAL_DAILY_LIMIT: "2",
  });
  try {
    const today = new Date().toISOString().slice(0, 10);
    await prisma.readerUsageDay.upsert({
      where: { day: today },
      create: { day: today, questionsCount: 2 },
      update: { questionsCount: 2 },
    });

    await assertOpaqueCapacity429(
      await selectPost(
        new Request("https://klarantwort.app/api/select", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.21",
          },
          body: JSON.stringify({ question: "Housing costs?" }),
        }),
      ),
      "POST /api/select",
    );

    let providerCalled = false;
    let answerCalled = false;
    await assertOpaqueCapacity429(
      await handleAskPost(
        new Request("https://klarantwort.app/api/ask", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.22",
          },
          body: JSON.stringify({ question: "Housing costs?" }),
        }),
        {
          database,
          authorize: authorizeReaderSession,
          selectForAnswer: async (_client, params) => {
            // Simulate an uncached embedding call invoking the lazy spend guard.
            await params.beforeSpend?.();
            providerCalled = true;
            throw new Error("should not run provider call when capped");
          },
          answerProceedings: async () => {
            answerCalled = true;
            throw new Error("should not call answerProceedings");
          },
        },
      ),
      "POST /api/ask",
    );
    assert.equal(providerCalled, false);
    assert.equal(answerCalled, false);

    await assertOpaqueCapacity429(
      await followUpPost(
        new Request("https://klarantwort.app/api/ask/follow-up", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.23",
          },
          body: JSON.stringify({
            question: "When does it apply?",
            language: "en",
            proceedingApiIds: ["339848"],
          }),
        }),
      ),
      "POST /api/ask/follow-up",
    );

    const publicHeaders = new Headers({ host: "klarantwort.app" });
    const invite = await issueReaderInvite(prisma, "Public session check");
    assert.deepEqual(
      await checkReaderPageAccess(publicHeaders, {
        detectActiveSession: true,
        prisma,
      }),
      { status: "allowed", inviteId: null },
    );
    const inviteHeaders = new Headers({
      host: "klarantwort.app",
      cookie: `${READER_INVITE_COOKIE}=${invite.token}`,
    });
    assert.deepEqual(
      await checkReaderPageAccess(inviteHeaders, {
        detectActiveSession: true,
        prisma,
      }),
      { status: "allowed", inviteId: invite.id },
    );
    await revokeReaderInvite(prisma, invite.id);
    assert.deepEqual(
      await checkReaderPageAccess(inviteHeaders, {
        detectActiveSession: true,
        prisma,
      }),
      { status: "allowed", inviteId: null },
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("in-memory public burst throttle rejects POST /api/select and POST /api/ask/follow-up without DATABASE_URL", async (t) => {
  const clientIp = "203.0.113.249";
  withEnv(t, {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "1",
    READER_PUBLIC_DAILY_LIMIT: "10",
    READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
    DATABASE_URL: undefined,
  });

  // Exhaust the client's 1/min burst bucket via authorizeReaderSession with a
  // throwing Prisma factory so we verify admission fails strictly pre-DB.
  let factoryCalled = 0;
  const factory = () => {
    factoryCalled += 1;
    throw new Error("DB should not be opened");
  };

  // First call admits and hits the throwing factory, which rolls back daily & concurrency
  // while leaving the burst hit recorded.
  await assert.rejects(() =>
    authorizeReaderSession(
      factory,
      new Headers({ host: "klarantwort.app", "x-forwarded-for": clientIp }),
      { consume: "burst", mode: "public" },
    ),
  );
  assert.equal(factoryCalled, 1);

  for (const [label, response] of [
    [
      "POST /api/select",
      await selectPost(
        new Request("https://klarantwort.app/api/select", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({ question: "Housing costs?" }),
        }),
      ),
    ],
    [
      "POST /api/ask/follow-up",
      await followUpPost(
        new Request("https://klarantwort.app/api/ask/follow-up", {
          method: "POST",
          headers: {
            host: "klarantwort.app",
            origin: "https://klarantwort.app",
            "content-type": "application/json",
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({
            question: "When?",
            language: "en",
            proceedingApiIds: ["339848"],
          }),
        }),
      ),
    ],
  ] as const) {
    assert.equal(response.status, 429, label);
    assert.ok(Number(response.headers.get("retry-after")) >= 1, label);
    const body = (await response.json()) as {
      error: { code: string; reason: string };
    };
    assert.equal(body.error.code, "rate_limited", label);
    assert.equal(body.error.reason, "burst", label);
  }
});

test("getPersonalDailyQuota returns only the reader's personal allowance and never leaks global caps", async () => {
  const prisma = await isolatedDatabase();
  try {
    const now = new Date("2026-12-28T10:00:00.000Z");
    const today = "2026-12-28";
    const env = {
      READER_PUBLIC_DAILY_LIMIT: "4",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "20",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
      READER_DEFAULT_DAILY_LIMIT: "7",
      READER_GLOBAL_DAILY_LIMIT: "1",
    };

    assert.equal(
      await getPersonalDailyQuota(new Headers({ host: "klarantwort.app" }), {
        mode: "disabled",
        now,
        env,
        prisma,
      }),
      null,
    );
    assert.equal(
      await getPersonalDailyQuota(new Headers({ host: "127.0.0.1:3000" }), {
        mode: "auto",
        now,
        env,
        prisma,
      }),
      null,
    );

    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 1 },
    });

    const limiter = createPublicClientLimiter();
    const ipv6A = new Headers({
      host: "klarantwort.app",
      "x-forwarded-for": "2001:db8:242:1::1",
    });
    const ipv6B = new Headers({
      host: "klarantwort.app",
      "x-forwarded-for": "2001:db8:242:1::abcd",
    });
    assert.deepEqual(
      await getPersonalDailyQuota(ipv6A, {
        mode: "public",
        now,
        env,
        publicLimiter: limiter,
      }),
      { remaining: 4, limit: 4 },
    );
    const higherGlobal = { ...env, READER_GLOBAL_DAILY_LIMIT: "50" };
    const spent = await authorizeReaderSession(prisma, ipv6A, {
      consume: "question",
      mode: "public",
      now,
      env: higherGlobal,
      publicLimiter: limiter,
    });
    assert.equal(spent.status, "allowed");
    if (spent.status === "allowed") spent.release?.();
    assert.deepEqual(
      await getPersonalDailyQuota(ipv6B, {
        mode: "public",
        now,
        env,
        publicLimiter: limiter,
      }),
      { remaining: 3, limit: 4 },
    );

    const customInvite = await issueReaderInvite(prisma, "Custom", {
      dailyLimit: 3,
    });
    const defaultInvite = await issueReaderInvite(prisma, "Default");
    await prisma.readerInvite.update({
      where: { id: customInvite.id },
      data: { usageDay: today, questionsToday: 2 },
    });

    const customHeaders = new Headers({
      host: "klarantwort.app",
      cookie: `${READER_INVITE_COOKIE}=${customInvite.token}`,
    });
    const defaultHeaders = new Headers({
      host: "klarantwort.app",
      cookie: `${READER_INVITE_COOKIE}=${defaultInvite.token}`,
    });
    assert.deepEqual(
      await getPersonalDailyQuota(customHeaders, {
        mode: "invite",
        now,
        env,
        prisma,
      }),
      { remaining: 1, limit: 3 },
    );
    assert.deepEqual(
      await getPersonalDailyQuota(defaultHeaders, {
        mode: "invite",
        now,
        env,
        prisma,
      }),
      { remaining: 7, limit: 7 },
    );
    assert.equal(
      await getPersonalDailyQuota(new Headers({ host: "klarantwort.app" }), {
        mode: "invite",
        now,
        env,
        prisma,
      }),
      null,
    );
    await revokeReaderInvite(prisma, customInvite.id);
    assert.equal(
      await getPersonalDailyQuota(customHeaders, {
        mode: "invite",
        now,
        env,
        prisma,
      }),
      null,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("public mode two-step follow-up admission via question_upgrade does not self-deadlock and refunds on global cap", async () => {
  const prisma = await isolatedDatabase();
  try {
    const limiter = createPublicClientLimiter();
    const headers = new Headers({
      host: "klarantwort.app",
      "x-forwarded-for": "2001:db8:242:99::1",
    });
    const env = {
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "1",
      READER_PUBLIC_DAILY_LIMIT: "10",
      READER_GLOBAL_DAILY_LIMIT: "1",
    };

    const pre = await authorizeReaderSession(prisma, headers, {
      consume: "burst",
      mode: "public",
      env,
      publicLimiter: limiter,
    });
    assert.equal(pre.status, "allowed");
    try {
      // Skips burst (already at 1/min) and concurrency (already at 1).
      const spend = await authorizeReaderSession(prisma, headers, {
        consume: "question_upgrade",
        mode: "public",
        env,
        publicLimiter: limiter,
      });
      assert.equal(spend.status, "allowed");

      // Second upgrade hits the global daily cap (1) and refunds personal daily back to 1.
      const capped = await authorizeReaderSession(prisma, headers, {
        consume: "question_upgrade",
        mode: "public",
        env,
        publicLimiter: limiter,
      });
      assert.deepEqual(capped, {
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      });
      assert.deepEqual(
        await getPersonalDailyQuota(headers, {
          mode: "public",
          env,
          publicLimiter: limiter,
        }),
        { remaining: 9, limit: 10 },
      );
    } finally {
      if (pre.status === "allowed") pre.release?.();
    }

    // Slot is free again after the outer release().
    const next = await authorizeReaderSession(prisma, headers, {
      consume: "burst",
      mode: "public",
      env: { ...env, READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10" },
      publicLimiter: limiter,
    });
    assert.deepEqual(next, {
      status: "rate_limited",
      scope: "global_daily",
      reason: "capacity",
    });
  } finally {
    await prisma.$disconnect();
  }
});
