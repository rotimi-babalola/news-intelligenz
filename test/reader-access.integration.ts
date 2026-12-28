import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DELETE as accessDelete,
  POST as accessPost,
} from "../app/api/access/route.js";
import { POST as followUpPost } from "../app/api/ask/follow-up/route.js";
import { handleAskPost } from "../app/api/ask/handler.js";
import { POST as selectPost } from "../app/api/select/route.js";
import { database } from "../src/db.js";
import {
  authorizeMcpRequest,
  issueInvite as issueMcpInvite,
} from "../src/mcp/auth.js";
import {
  authorizeReaderSession,
  checkReaderPageAccess,
  getPersonalDailyQuota,
  issueReaderInvite,
  listReaderInvites,
  revokeReaderInvite,
  verifyReaderInviteCode,
} from "../src/reader/access.js";
import { READER_INVITE_COOKIE } from "../src/reader/access-policy.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import { isolatedDatabase } from "./dip-test-db.js";

test("reader invites are hashed, listable without secrets, individually revocable, and isolated from MCP tokens", async () => {
  const prisma = await isolatedDatabase();
  try {
    const first = await issueReaderInvite(prisma, "Friend A", {
      dailyLimit: 12,
    });
    const second = await issueReaderInvite(prisma, "Friend B");

    const stored = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert.equal(stored.label, "Friend A");
    assert.equal(stored.dailyLimit, 12);
    assert.notEqual(stored.verifier, first.token);
    assert.equal(JSON.stringify(stored).includes(first.token), false);

    const listed = await listReaderInvites(prisma);
    assert.equal(listed.length, 2);
    assert.equal(JSON.stringify(listed).includes(first.token), false);
    assert.equal(JSON.stringify(listed).includes(stored.verifier), false);
    const listedFirst = listed.find((item) => item.id === first.id);
    assert.ok(listedFirst);
    assert.equal(listedFirst.status, "active");
    assert.equal(listedFirst.effectiveDailyLimit, 12);
    assert.equal(listedFirst.questionsToday, 0);

    // Valid invite authenticates deployed host and updates lastUsedAt.
    const verified = await verifyReaderInviteCode(prisma, first.token);
    assert.equal(verified.valid, true);
    const allowed = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${first.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(allowed.status, "allowed");
    assert.equal(allowed.inviteId, first.id);

    const refreshed = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert.ok(refreshed.lastUsedAt);

    // Localhost auto mode bypasses invite requirement; explicit invite mode enforces it.
    const localAuto = await authorizeReaderSession(
      prisma,
      new Headers({ host: "127.0.0.1:3000" }),
      { mode: "auto" },
    );
    assert.equal(localAuto.status, "allowed");
    assert.equal(localAuto.inviteId, null);

    const localForced = await authorizeReaderSession(
      prisma,
      new Headers({ host: "127.0.0.1:3000" }),
      { mode: "invite" },
    );
    assert.equal(localForced.status, "unauthorized");

    // Revocation takes effect immediately without affecting other invites,
    // and malformed UUIDs return false cleanly instead of throwing Postgres errors.
    assert.equal(await revokeReaderInvite(prisma, "not-a-uuid"), false);
    assert.equal(await revokeReaderInvite(prisma, first.id), true);
    assert.equal(await revokeReaderInvite(prisma, first.id), false);

    const revokedVerify = await verifyReaderInviteCode(prisma, first.token);
    assert.equal(revokedVerify.valid, false);
    const revokedSession = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${first.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(revokedSession.status, "unauthorized");

    const stillActive = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${second.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(stillActive.status, "allowed");
    assert.equal(stillActive.inviteId, second.id);

    // MCP tokens and reader invites never cross-authorize.
    const mcpInvite = await issueMcpInvite(prisma, "MCP agent");
    const mcpAsReader = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${mcpInvite.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(mcpAsReader.status, "unauthorized");
    assert.equal(
      await authorizeMcpRequest(prisma, `Bearer ${second.token}`),
      401,
    );

    // /api/access JSON unlock, form unlock with safe next, sign-out, and invalid rejection.
    const jsonUnlock = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          code: second.token,
          next: "/ask?q=grid+charges&l=en",
        }),
      }),
    );
    assert.equal(jsonUnlock.status, 200);
    const jsonCookie = jsonUnlock.headers.get("set-cookie") ?? "";
    assert.ok(jsonCookie.includes(`${READER_INVITE_COOKIE}=${second.token}`));
    assert.ok(jsonCookie.includes("HttpOnly"));
    assert.ok(jsonCookie.includes("Secure"));
    assert.deepEqual(await jsonUnlock.json(), {
      kind: "authorized",
      next: "/ask?q=grid+charges&l=en",
    });
    // Valid unlock must not consume question or burst quota.
    const afterUnlock = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: second.id },
    });
    assert.equal(afterUnlock.questionsToday, 0);
    assert.equal(afterUnlock.requestsInWindow, 0);

    // Form POST with unsafe external next redirects safely to "/".
    const formUnlock = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code: second.token,
          next: "https://evil.example/steal",
        }),
      }),
    );
    assert.equal(formUnlock.status, 303);
    assert.equal(formUnlock.headers.get("location"), "/");
    assert.ok(
      (formUnlock.headers.get("set-cookie") ?? "").includes(
        `${READER_INVITE_COOKIE}=${second.token}`,
      ),
    );

    // Revoked invite fails with 401 (JSON) and 303 ?error=invalid (form).
    const revokedJson = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({ code: first.token }),
      }),
    );
    assert.equal(revokedJson.status, 401);

    const revokedForm = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code: first.token,
          next: "/ask?q=test",
        }),
      }),
    );
    assert.equal(revokedForm.status, 303);
    assert.equal(
      revokedForm.headers.get("location"),
      "/access?error=invalid&next=%2Fask%3Fq%3Dtest",
    );

    // Form sign-out clears the session cookie and redirects to /access.
    const formSignOut = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ intent: "signout" }),
      }),
    );
    assert.equal(formSignOut.status, 303);
    assert.equal(formSignOut.headers.get("location"), "/access");
    assert.ok(
      (formSignOut.headers.get("set-cookie") ?? "").includes("Max-Age=0"),
    );

    // DELETE clears the session cookie.
    const signedOut = await accessDelete(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "DELETE",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
        },
      }),
    );
    assert.equal(signedOut.status, 200);
    assert.ok(
      (signedOut.headers.get("set-cookie") ?? "").includes("Max-Age=0"),
    );

    // Failed unlock attempts throttle with 429 on /api/access while valid unlocks do not consume quota.
    const throttleIp = "203.0.113.42";
    for (let attempt = 1; attempt <= 9; attempt++) {
      const bad = await accessPost(
        new Request("https://klarantwort.onrender.com/api/access", {
          method: "POST",
          headers: {
            host: "klarantwort.onrender.com",
            origin: "https://klarantwort.onrender.com",
            "x-forwarded-for": throttleIp,
            "content-type": "application/json",
          },
          body: JSON.stringify({ code: "bad-code" }),
        }),
      );
      assert.equal(bad.status, 401, `attempt ${attempt}`);
    }
    const throttled = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "x-forwarded-for": throttleIp,
          "content-type": "application/json",
        },
        body: JSON.stringify({ code: "bad-code" }),
      }),
    );
    assert.equal(throttled.status, 429);
    const throttledBody = (await throttled.json()) as {
      error: { code: string };
    };
    assert.equal(throttledBody.error.code, "rate_limited");

    // Kill switch (READER_ACCESS_MODE=disabled) refuses POST /api/access with
    // 503 (JSON) and 303 /access (form) without setting a session cookie.
    const previousMode = process.env.READER_ACCESS_MODE;
    try {
      process.env.READER_ACCESS_MODE = "disabled";
      const pausedJson = await accessPost(
        new Request("https://klarantwort.onrender.com/api/access", {
          method: "POST",
          headers: {
            host: "klarantwort.onrender.com",
            origin: "https://klarantwort.onrender.com",
            "content-type": "application/json",
          },
          body: JSON.stringify({ code: second.token }),
        }),
      );
      assert.equal(pausedJson.status, 503);
      assert.equal(pausedJson.headers.get("set-cookie"), null);
      const pausedBody = (await pausedJson.json()) as {
        error: { code: string };
      };
      assert.equal(pausedBody.error.code, "service_paused");

      const pausedForm = await accessPost(
        new Request("https://klarantwort.onrender.com/api/access", {
          method: "POST",
          headers: {
            host: "klarantwort.onrender.com",
            origin: "https://klarantwort.onrender.com",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ code: second.token }),
        }),
      );
      assert.equal(pausedForm.status, 303);
      assert.equal(pausedForm.headers.get("location"), "/access");
      assert.equal(pausedForm.headers.get("set-cookie"), null);
    } finally {
      if (previousMode === undefined) delete process.env.READER_ACCESS_MODE;
      else process.env.READER_ACCESS_MODE = previousMode;
    }
  } finally {
    await prisma.$disconnect();
  }
});

test("reader quotas enforce burst limits, per-invite daily overrides, global caps, UTC rollover, concurrency, and kill switch", async () => {
  const prisma = await isolatedDatabase();
  try {
    const alice = await issueReaderInvite(prisma, "Alice", { dailyLimit: 2 });
    const bob = await issueReaderInvite(prisma, "Bob");
    const aliceHeaders = new Headers({
      host: "preview.example.org",
      cookie: `${READER_INVITE_COOKIE}=${alice.token}`,
    });
    const bobHeaders = new Headers({
      host: "preview.example.org",
      cookie: `${READER_INVITE_COOKIE}=${bob.token}`,
    });

    const day1 = new Date("2026-12-13T10:00:00.000Z");
    const env = {
      READER_BURST_LIMIT_PER_MINUTE: "3",
      READER_DEFAULT_DAILY_LIMIT: "5",
      READER_GLOBAL_DAILY_LIMIT: "4",
    };

    // Kill switch refuses immediately without incrementing any counter.
    const paused = await authorizeReaderSession(prisma, aliceHeaders, {
      consume: "question",
      mode: "disabled",
      now: day1,
      env,
    });
    assert.deepEqual(paused, { status: "service_paused" });

    // Burst cap (3/min) applies to /api/select bursts while daily quota remains,
    // and resets cleanly after 60s.
    for (let i = 0; i < 3; i++) {
      assert.equal(
        (
          await authorizeReaderSession(prisma, aliceHeaders, {
            consume: "burst",
            mode: "auto",
            now: day1,
            env,
          })
        ).status,
        "allowed",
      );
    }
    assert.deepEqual(
      await authorizeReaderSession(prisma, aliceHeaders, {
        consume: "burst",
        mode: "auto",
        now: day1,
        env,
      }),
      {
        status: "rate_limited",
        scope: "invite_burst",
        reason: "burst",
        retryAfterSeconds: 60,
      },
    );
    const afterBurstWindow = new Date(day1.getTime() + 60_001);

    // Per-invite custom daily cap (Alice = 2) allows 2 questions, then refuses
    // both further questions AND /api/select burst calls so zero embedding spend leaks.
    assert.equal(
      (
        await authorizeReaderSession(prisma, aliceHeaders, {
          consume: "question",
          mode: "auto",
          now: afterBurstWindow,
          env,
        })
      ).status,
      "allowed",
    );
    assert.equal(
      (
        await authorizeReaderSession(prisma, aliceHeaders, {
          consume: "question",
          mode: "auto",
          now: afterBurstWindow,
          env,
        })
      ).status,
      "allowed",
    );
    assert.deepEqual(
      await authorizeReaderSession(prisma, aliceHeaders, {
        consume: "question",
        mode: "auto",
        now: afterBurstWindow,
        env,
      }),
      {
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      },
    );
    assert.deepEqual(
      await authorizeReaderSession(prisma, aliceHeaders, {
        consume: "burst",
        mode: "auto",
        now: new Date(afterBurstWindow.getTime() + 60_001),
        env,
      }),
      {
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      },
    );

    // Default daily cap fallback (Bob has dailyLimit = null -> uses READER_DEFAULT_DAILY_LIMIT)
    // plus atomic concurrency at global daily limit boundary:
    // Alice already used 2 of 4 global slots; Bob fires 6 concurrent questions
    // with high burst cap -> strictly 2 succeed and 4 get global_daily, with
    // Bob's invite counter rolled back on rejected attempts (questionsToday === 2).
    const concurrentEnv = {
      READER_BURST_LIMIT_PER_MINUTE: "20",
      READER_DEFAULT_DAILY_LIMIT: "10",
      READER_GLOBAL_DAILY_LIMIT: "4",
    };
    const raceResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        authorizeReaderSession(prisma, bobHeaders, {
          consume: "question",
          mode: "auto",
          now: afterBurstWindow,
          env: concurrentEnv,
        }),
      ),
    );
    const allowedCount = raceResults.filter(
      (result) => result.status === "allowed",
    ).length;
    const globalLimitedCount = raceResults.filter(
      (result) =>
        result.status === "rate_limited" && result.scope === "global_daily",
    ).length;
    assert.equal(allowedCount, 2);
    assert.equal(globalLimitedCount, 4);

    // Default cap also enforces per-invite limit when global cap is higher.
    const defaultCapEnv = {
      READER_BURST_LIMIT_PER_MINUTE: "20",
      READER_DEFAULT_DAILY_LIMIT: "2",
      READER_GLOBAL_DAILY_LIMIT: "50",
    };
    assert.deepEqual(
      await authorizeReaderSession(prisma, bobHeaders, {
        consume: "question",
        mode: "auto",
        now: afterBurstWindow,
        env: defaultCapEnv,
      }),
      {
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      },
    );

    const usageRow = await prisma.readerUsageDay.findUniqueOrThrow({
      where: { day: "2026-12-13" },
    });
    assert.equal(usageRow.questionsCount, 4);

    const bobRow = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: bob.id },
    });
    assert.equal(bobRow.questionsToday, 2);

    // UTC-day rollover resets both per-invite and global daily counters, while
    // backward clock skew across midnight never resets the newer day to zero.
    const day2 = new Date("2026-12-14T00:00:05.000Z");
    assert.equal(
      (
        await authorizeReaderSession(prisma, aliceHeaders, {
          consume: "question",
          mode: "auto",
          now: day2,
          env: concurrentEnv,
        })
      ).status,
      "allowed",
    );
    // Two-step follow-up admission (`countBurst: false`) consumes the remaining
    // daily slot without double-counting the burst counter.
    assert.equal(
      (
        await authorizeReaderSession(prisma, aliceHeaders, {
          consume: "question",
          countBurst: false,
          mode: "auto",
          now: day2,
          env: concurrentEnv,
        })
      ).status,
      "allowed",
    );
    const aliceDay2 = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: alice.id },
    });
    assert.equal(aliceDay2.questionsToday, 2);
    assert.equal(aliceDay2.requestsInWindow, 1);

    // An earlier timestamp (clock skew back to day1) must NOT reset day2's cap.
    assert.deepEqual(
      await authorizeReaderSession(prisma, aliceHeaders, {
        consume: "question",
        mode: "auto",
        now: new Date("2026-12-13T23:59:59.000Z"),
        env: concurrentEnv,
      }),
      {
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      },
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("public mode enforces atomic ReaderUsageDay cap, per-client limits, UTC rollover, kill switch, and hides global counts on APIs", async () => {
  const prisma = await isolatedDatabase();
  try {
    const publicHeaders = new Headers({ host: "klarantwort.app" });
    const day1 = new Date("2026-12-20T12:00:00.000Z");
    const publicLimiter = createPublicClientLimiter();
    const env = {
      READER_GLOBAL_DAILY_LIMIT: "3",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "2",
      READER_PUBLIC_DAILY_LIMIT: "20",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "2",
    };

    // Kill switch refuses immediately with zero writes.
    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "question",
        mode: "disabled",
        now: day1,
        env,
        publicLimiter,
      }),
      { status: "service_paused" },
    );
    assert.equal(await prisma.readerUsageDay.count(), 0);

    // consume: "none" and "burst" do not consume a question slot while below cap.
    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "none",
        mode: "public",
        now: day1,
        env,
        publicLimiter,
      }),
      { status: "allowed", inviteId: null },
    );
    const burstCheck = await authorizeReaderSession(prisma, publicHeaders, {
      consume: "burst",
      mode: "public",
      now: day1,
      env,
      publicLimiter,
    });
    assert.equal(burstCheck.status, "allowed");
    if (burstCheck.status === "allowed") burstCheck.release?.();
    assert.equal(await prisma.readerUsageDay.count(), 0);

    // Public burst cap enforces per-client limits while below daily cap,
    // isolates other clients, refuses before any DB quota write, and resets
    // after the rolling 60-second window.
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
      env,
      publicLimiter: burstLimiter,
    });
    assert.equal(a1.status, "allowed");
    if (a1.status === "allowed") a1.release?.();

    const a2 = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: day1,
      env,
      publicLimiter: burstLimiter,
    });
    assert.equal(a2.status, "allowed");
    if (a2.status === "allowed") a2.release?.();

    assert.deepEqual(
      await authorizeReaderSession(prisma, burstClientA, {
        consume: "burst",
        mode: "public",
        now: day1,
        env,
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
      env,
      publicLimiter: burstLimiter,
    });
    assert.equal(b1.status, "allowed");
    if (b1.status === "allowed") b1.release?.();

    const a3 = await authorizeReaderSession(prisma, burstClientA, {
      consume: "burst",
      mode: "public",
      now: new Date(day1.getTime() + 60_000),
      env,
      publicLimiter: burstLimiter,
    });
    assert.equal(a3.status, "allowed");
    if (a3.status === "allowed") a3.release?.();
    assert.equal(await prisma.readerUsageDay.count(), 0);

    // Per-client concurrency cap refuses before DB writes, and personal daily
    // cap refuses before DB writes too.
    const concLimiter = createPublicClientLimiter();
    const concEnv = {
      ...env,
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

    // Concurrent race at global daily cap boundary using distinct client IPs:
    // 8 simultaneous questions against limit 3 -> strictly 3 allowed and 5
    // refused with global_daily / capacity. Rejected clients also have their
    // personal daily counters refunded and concurrency slots released.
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
          env,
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
        env,
        publicLimiter: raceLimiter,
      });
      assert.deepEqual(quota, { remaining: 20, limit: 20 });
    }

    const day1Row = await prisma.readerUsageDay.findUniqueOrThrow({
      where: { day: "2026-12-20" },
    });
    assert.equal(day1Row.questionsCount, 3);

    // Exhausted cap blocks both further questions and burst checks.
    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "question",
        mode: "public",
        now: day1,
        env,
        publicLimiter: raceLimiter,
      }),
      { status: "rate_limited", scope: "global_daily", reason: "capacity" },
    );
    assert.deepEqual(
      await authorizeReaderSession(prisma, publicHeaders, {
        consume: "burst",
        mode: "public",
        now: day1,
        env,
        publicLimiter: raceLimiter,
      }),
      { status: "rate_limited", scope: "global_daily", reason: "capacity" },
    );

    // UTC-day rollover opens a fresh day while preserving day1's row.
    const day2 = new Date("2026-12-21T00:00:01.000Z");
    const day2Allowed = await authorizeReaderSession(prisma, publicHeaders, {
      consume: "question",
      mode: "public",
      now: day2,
      env,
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

    // Route-level check: once today's global cap is reached, /api/select,
    // /api/ask, and /api/ask/follow-up return 429 rate_limited (reason: capacity)
    // without running selection/generation or disclosing global limits/counts.
    const today = new Date().toISOString().slice(0, 10);
    await prisma.readerUsageDay.upsert({
      where: { day: today },
      create: { day: today, questionsCount: 2 },
      update: { questionsCount: 2 },
    });

    const previousMode = process.env.READER_ACCESS_MODE;
    const previousLimit = process.env.READER_GLOBAL_DAILY_LIMIT;
    try {
      process.env.READER_ACCESS_MODE = "public";
      process.env.READER_GLOBAL_DAILY_LIMIT = "2";

      const assertOpaque429 = async (response: Response, label: string) => {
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
      };

      await assertOpaque429(
        await selectPost(
          new Request("https://klarantwort.app/api/select", {
            method: "POST",
            headers: {
              host: "klarantwort.app",
              origin: "https://klarantwort.app",
              "content-type": "application/json",
            },
            body: JSON.stringify({ question: "Housing costs?" }),
          }),
        ),
        "POST /api/select",
      );

      let selectCalled = false;
      let answerCalled = false;
      await assertOpaque429(
        await handleAskPost(
          new Request("https://klarantwort.app/api/ask", {
            method: "POST",
            headers: {
              host: "klarantwort.app",
              origin: "https://klarantwort.app",
              "content-type": "application/json",
            },
            body: JSON.stringify({ question: "Housing costs?" }),
          }),
          {
            database,
            authorize: authorizeReaderSession,
            selectForAnswer: async () => {
              selectCalled = true;
              throw new Error("should not call selectForAnswer");
            },
            answerProceedings: async () => {
              answerCalled = true;
              throw new Error("should not call answerProceedings");
            },
          },
        ),
        "POST /api/ask",
      );
      assert.equal(selectCalled, false);
      assert.equal(answerCalled, false);

      await assertOpaque429(
        await followUpPost(
          new Request("https://klarantwort.app/api/ask/follow-up", {
            method: "POST",
            headers: {
              host: "klarantwort.app",
              origin: "https://klarantwort.app",
              "content-type": "application/json",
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

      // checkReaderPageAccess with detectActiveSession populates inviteId only
      // for an active (non-revoked) invite cookie in public mode.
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
      if (previousMode === undefined) delete process.env.READER_ACCESS_MODE;
      else process.env.READER_ACCESS_MODE = previousMode;
      if (previousLimit === undefined)
        delete process.env.READER_GLOBAL_DAILY_LIMIT;
      else process.env.READER_GLOBAL_DAILY_LIMIT = previousLimit;
    }
  } finally {
    await prisma.$disconnect();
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

    // disabled and auto-on-loopback return null.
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

    // Exhaust the global cap completely — personal quota must NOT shrink or reflect it.
    await prisma.readerUsageDay.create({
      data: { day: today, questionsCount: 1 },
    });

    // Public mode: backed by normalized IPv6 /64 daily bucket.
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

    // Invite mode: custom override and default cap, missing/revoked -> null.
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

test("public mode two-step follow-up admission does not self-deadlock when max concurrency is 1", async () => {
  const prisma = await isolatedDatabase();
  try {
    const limiter = createPublicClientLimiter();
    const headers = new Headers({
      host: "klarantwort.app",
      "x-forwarded-for": "2001:db8:242:99::1",
    });
    const env = {
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10",
      READER_PUBLIC_DAILY_LIMIT: "10",
      READER_GLOBAL_DAILY_LIMIT: "50",
    };

    const pre = await authorizeReaderSession(prisma, headers, {
      consume: "burst",
      mode: "public",
      env,
      publicLimiter: limiter,
    });
    assert.equal(pre.status, "allowed");
    try {
      const spend = await authorizeReaderSession(prisma, headers, {
        consume: "question",
        countBurst: false,
        acquireConcurrency: false,
        mode: "public",
        env,
        publicLimiter: limiter,
      });
      assert.equal(spend.status, "allowed");
    } finally {
      if (pre.status === "allowed") pre.release?.();
    }

    // Slot is free again after the outer release().
    const next = await authorizeReaderSession(prisma, headers, {
      consume: "burst",
      mode: "public",
      env,
      publicLimiter: limiter,
    });
    assert.equal(next.status, "allowed");
    if (next.status === "allowed") next.release?.();
  } finally {
    await prisma.$disconnect();
  }
});
