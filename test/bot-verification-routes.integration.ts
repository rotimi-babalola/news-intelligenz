import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { handleAskPost } from "../app/api/ask/handler.js";
import { handleFollowUpPost } from "../app/api/ask/follow-up/handler.js";
import { handleSelectPost } from "../app/api/select/handler.js";
import { handleVerifyHumanPost } from "../app/api/verify-human/handler.js";
import {
  createVerificationBurstThrottle,
  READER_VERIFICATION_COOKIE,
  readBotVerificationConfig,
  signVerificationCookie,
  TURNSTILE_EXPECTED_ACTION,
} from "../src/reader/bot-verification.js";
import { authorizeReaderSession } from "../src/reader/access.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import { isolatedDatabase } from "./dip-test-db.js";
import { streamedRequest, withEnv } from "./reader-test-helpers.js";

const BASE_TURNSTILE_ENV = {
  READER_ACCESS_MODE: "public",
  READER_TRUSTED_PROXY_MODE: "traefik",
  TURNSTILE_SITE_KEY: "0x4AAAAAAAtestsite",
  TURNSTILE_SECRET_KEY: "0x4AAAAAAAtestsecret",
  TURNSTILE_EXPECTED_HOSTNAMES: "klarantwort.app",
  READER_VERIFICATION_SECRET: "integration-test-signing-secret-32b",
  READER_VERIFICATION_TTL_SECONDS: "1800",
  READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "10",
  READER_PUBLIC_DAILY_LIMIT: "10",
  READER_GLOBAL_DAILY_LIMIT: "10",
  READER_BOT_VERIFICATION_BYPASS: undefined,
  TURNSTILE_SITEVERIFY_URL: undefined,
};

async function startMockSiteverify(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const params = new URLSearchParams(
        Buffer.concat(chunks).toString("utf8"),
      );
      const token = params.get("response");
      res.writeHead(200, { "content-type": "application/json" });
      if (token === "mock-good-token") {
        res.end(
          JSON.stringify({
            success: true,
            action: TURNSTILE_EXPECTED_ACTION,
            hostname: "klarantwort.app",
          }),
        );
      } else {
        res.end(JSON.stringify({ success: false }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not bind mock siteverify server");
  }
  return {
    url: `http://127.0.0.1:${address.port}/siteverify`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

function cookiePairFromSetCookie(header: string | null): string {
  assert.ok(header, "Expected Set-Cookie header");
  return header.split(";")[0] ?? "";
}

test("POST /api/verify-human enforces CSRF, kill switch, 16 KB cap, burst throttle, fail-closed config, and mints signed cookie via Siteverify", async (t) => {
  const mock = await startMockSiteverify();
  t.after(() => mock.close());

  withEnv(t, {
    ...BASE_TURNSTILE_ENV,
    TURNSTILE_SITEVERIFY_URL: mock.url,
  });

  // Cross-origin CSRF rejected.
  const csrf = await handleVerifyHumanPost(
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: "mock-good-token" }),
    }),
  );
  assert.equal(csrf.status, 403);
  assert.equal(
    ((await csrf.json()) as { error: { code: string } }).error.code,
    "forbidden",
  );

  // Disabled kill switch returns 503.
  const paused = await handleVerifyHumanPost(
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: "mock-good-token" }),
    }),
    { env: { ...BASE_TURNSTILE_ENV, READER_ACCESS_MODE: "disabled" } },
  );
  assert.equal(paused.status, 503);

  // >16 KB body returns 413.
  const oversized = await handleVerifyHumanPost(
    streamedRequest(
      "https://klarantwort.app/api/verify-human",
      JSON.stringify({ token: "x".repeat(17_000) }),
      {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
      },
    ),
  );
  assert.equal(oversized.status, 413);

  // Misconfigured env fails closed with 403 verification_unavailable and clears stale cookie.
  const misconfigured = await handleVerifyHumanPost(
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.10",
        cookie: `${READER_VERIFICATION_COOKIE}=stale`,
      },
      body: JSON.stringify({ token: "mock-good-token" }),
    }),
    {
      env: {
        ...BASE_TURNSTILE_ENV,
        TURNSTILE_SECRET_KEY: undefined,
      },
      burstThrottle: createVerificationBurstThrottle(),
    },
  );
  assert.equal(misconfigured.status, 403);
  assert.equal(
    ((await misconfigured.json()) as { error: { code: string } }).error.code,
    "verification_unavailable",
  );
  assert.match(misconfigured.headers.get("set-cookie") ?? "", /Max-Age=0/);

  // Failed token against mock Siteverify returns 403 verification_failed and clears stale cookie.
  const bad = await handleVerifyHumanPost(
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.10",
        cookie: `${READER_VERIFICATION_COOKIE}=stale`,
      },
      body: JSON.stringify({ token: "bad-token" }),
    }),
    { burstThrottle: createVerificationBurstThrottle() },
  );
  assert.equal(bad.status, 403);
  assert.equal(
    ((await bad.json()) as { error: { code: string } }).error.code,
    "verification_failed",
  );
  assert.match(bad.headers.get("set-cookie") ?? "", /Max-Age=0/);

  // Valid token against real local mock Siteverify mints signed HttpOnly Secure cookie.
  const good = await handleVerifyHumanPost(
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.10",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ token: "mock-good-token" }),
    }),
    { burstThrottle: createVerificationBurstThrottle() },
  );
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), { kind: "verified" });
  const setCookie = good.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /^klarantwort_verified=v1\.\d+\./);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Secure/);

  // Burst throttle caps repeated attempts with 429 + Retry-After.
  const tinyThrottle = createVerificationBurstThrottle();
  const burstEnv = {
    ...BASE_TURNSTILE_ENV,
    TURNSTILE_SITEVERIFY_URL: mock.url,
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "1",
  };
  const makeVerifyReq = () =>
    new Request("https://klarantwort.app/api/verify-human", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.12",
      },
      body: JSON.stringify({ token: "mock-good-token" }),
    });
  assert.equal(
    (
      await handleVerifyHumanPost(makeVerifyReq(), {
        env: burstEnv,
        burstThrottle: tinyThrottle,
      })
    ).status,
    200,
  );
  const throttled = await handleVerifyHumanPost(makeVerifyReq(), {
    env: burstEnv,
    burstThrottle: tinyThrottle,
  });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get("retry-after")) >= 1);

  // inactive, bypassed, and misconfigured modes do not consume burst throttle slots.
  for (const modeEnv of [
    { ...BASE_TURNSTILE_ENV, READER_ACCESS_MODE: "auto" },
    { ...BASE_TURNSTILE_ENV, READER_BOT_VERIFICATION_BYPASS: "1" },
  ]) {
    const sharedThrottle = createVerificationBurstThrottle();
    const tiny = { ...modeEnv, READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "1" };
    for (let i = 0; i < 2; i++) {
      const res = await handleVerifyHumanPost(makeVerifyReq(), {
        env: tiny,
        burstThrottle: sharedThrottle,
      });
      assert.equal(res.status, 200);
    }
  }
  const misconfigThrottle = createVerificationBurstThrottle();
  const misconfigEnv = {
    ...BASE_TURNSTILE_ENV,
    TURNSTILE_SECRET_KEY: undefined,
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "1",
  };
  for (let i = 0; i < 2; i++) {
    const res = await handleVerifyHumanPost(makeVerifyReq(), {
      env: misconfigEnv,
      burstThrottle: misconfigThrottle,
    });
    assert.equal(res.status, 403);
    assert.equal(
      ((await res.json()) as { error: { code: string } }).error.code,
      "verification_unavailable",
    );
  }
});

test("public /api/select, /api/ask, and /api/ask/follow-up require signed cookie or verified Turnstile token before DB or model calls", async (t) => {
  const prisma = await isolatedDatabase();
  const limiter = createPublicClientLimiter();
  withEnv(t, BASE_TURNSTILE_ENV);

  try {
    const config = readBotVerificationConfig(BASE_TURNSTILE_ENV);
    assert.equal(config.status, "active");

    let dbCalls = 0;
    let modelCalls = 0;
    const countedDb = () => {
      dbCalls += 1;
      return prisma;
    };
    const authorize = (
      client: Parameters<typeof authorizeReaderSession>[0],
      headers: Parameters<typeof authorizeReaderSession>[1],
      opts?: Parameters<typeof authorizeReaderSession>[2],
    ) =>
      authorizeReaderSession(client, headers, {
        ...opts,
        publicLimiter: limiter,
      });

    const makeReq = (
      path: string,
      ip: string,
      body: Record<string, unknown>,
      cookie?: string,
    ) =>
      new Request(`https://klarantwort.app${path}`, {
        method: "POST",
        headers: {
          host: "klarantwort.app",
          origin: "https://klarantwort.app",
          "content-type": "application/json",
          "x-forwarded-for": ip,
          "x-forwarded-proto": "https",
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      });

    // 1. Missing verification returns 403 verification_required with 0 DB/model spend.
    for (const [label, res] of [
      [
        "select",
        await handleSelectPost(
          makeReq("/api/select", "203.0.113.20", { question: "Housing?" }),
          {
            database: countedDb,
            authorize,
            selectForAnswer: async () => {
              modelCalls += 1;
              return { kind: "selected", matched: 0, dossiers: [] };
            },
          },
        ),
      ],
      [
        "ask",
        await handleAskPost(
          makeReq("/api/ask", "203.0.113.20", { question: "Housing?" }),
          {
            database: countedDb,
            authorize,
            selectForAnswer: async () => {
              modelCalls += 1;
              return { kind: "selected", matched: 0, dossiers: [] };
            },
            answerProceedings: async () => {
              modelCalls += 1;
              throw new Error("unused");
            },
          },
        ),
      ],
      [
        "follow-up",
        await handleFollowUpPost(
          makeReq("/api/ask/follow-up", "203.0.113.20", {
            question: "When?",
            language: "en",
            proceedingApiIds: ["339848"],
          }),
          {
            database: countedDb,
            authorize,
            selectForFollowUp: async () => {
              modelCalls += 1;
              return { kind: "answer", matched: 0, dossiers: [] };
            },
            answerProceedings: async () => {
              modelCalls += 1;
              throw new Error("unused");
            },
            getPersonalDailyQuota: async () => null,
          },
        ),
      ],
    ] as const) {
      assert.equal(res.status, 403, label);
      assert.equal(
        ((await res.json()) as { error: { code: string } }).error.code,
        "verification_required",
        label,
      );
    }
    assert.equal(dbCalls, 0);
    assert.equal(modelCalls, 0);
    assert.equal(await prisma.readerUsageDay.count(), 0);

    // 2. Cross-subnet cookie is rejected and cleared with 0 DB/model spend.
    const otherSubnetCookie = `${READER_VERIFICATION_COOKIE}=${signVerificationCookie("2001:0db8:9999:0001::/64", config)}`;
    const crossSubnet = await handleSelectPost(
      makeReq(
        "/api/select",
        "2001:db8:abcd:12::1",
        { question: "Housing?" },
        otherSubnetCookie,
      ),
      {
        database: countedDb,
        authorize,
        selectForAnswer: async () => {
          modelCalls += 1;
          return { kind: "selected", matched: 0, dossiers: [] };
        },
      },
    );
    assert.equal(crossSubnet.status, 403);
    assert.match(crossSubnet.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.equal(dbCalls, 0);
    assert.equal(modelCalls, 0);

    // 3. Valid cookie bound to IPv6 /64 allows another host in the SAME /64.
    const sameSubnetCookie = `${READER_VERIFICATION_COOKIE}=${signVerificationCookie("2001:0db8:abcd:0012::/64", config)}`;
    const allowedByCookie = await handleSelectPost(
      makeReq(
        "/api/select",
        "2001:db8:abcd:12::beef",
        { question: "Housing?" },
        sameSubnetCookie,
      ),
      {
        database: countedDb,
        authorize,
        selectForAnswer: async () => ({
          kind: "selected",
          matched: 0,
          dossiers: [],
        }),
      },
    );
    assert.equal(allowedByCookie.status, 200);

    // 4. Inline turnstileToken verifies via injected verifier and sets signed cookie on response.
    const inlineOk = await handleAskPost(
      makeReq("/api/ask", "203.0.113.30", {
        question: "Housing?",
        turnstileToken: "good-inline-token",
      }),
      {
        database: countedDb,
        authorize,
        verifyTurnstile: async ({ token }) =>
          token === "good-inline-token"
            ? { ok: true }
            : { ok: false, code: "verification_failed" },
        selectForAnswer: async () => ({
          kind: "selected",
          matched: 0,
          dossiers: [],
        }),
        answerProceedings: async () => ({
          language: "en",
          status: "abstain",
          matched: 0,
          sections: [],
          limitation: null,
        }),
      },
    );
    assert.equal(inlineOk.status, 200);
    const issuedCookie = cookiePairFromSetCookie(
      inlineOk.headers.get("set-cookie"),
    );
    assert.match(issuedCookie, /^klarantwort_verified=v1\.\d+\./);

    // 5. Invalid inline token fails closed with 403 verification_failed and 0 DB/model spend.
    const dbBeforeBadInline = dbCalls;
    const inlineBad = await handleFollowUpPost(
      makeReq("/api/ask/follow-up", "203.0.113.31", {
        question: "When?",
        language: "en",
        proceedingApiIds: ["339848"],
        turnstileToken: "bad-inline-token",
      }),
      {
        database: countedDb,
        authorize,
        verifyTurnstile: async () => ({
          ok: false,
          code: "verification_failed",
        }),
        selectForFollowUp: async () => {
          modelCalls += 1;
          return { kind: "answer", matched: 0, dossiers: [] };
        },
        answerProceedings: async () => {
          modelCalls += 1;
          throw new Error("unused");
        },
        getPersonalDailyQuota: async () => null,
      },
    );
    assert.equal(inlineBad.status, 403);
    assert.equal(
      ((await inlineBad.json()) as { error: { code: string } }).error.code,
      "verification_failed",
    );
    assert.equal(dbCalls, dbBeforeBadInline);
    assert.equal(modelCalls, 0);

    // 6. A 500 error after inline verification still preserves Set-Cookie so the consumed token is not lost.
    const inlineError = await handleAskPost(
      makeReq("/api/ask", "203.0.113.32", {
        question: "Housing?",
        turnstileToken: "good-inline-token-500",
      }),
      {
        database: countedDb,
        authorize,
        verifyTurnstile: async () => ({ ok: true }),
        selectForAnswer: async () => ({
          kind: "selected",
          matched: 0,
          dossiers: [],
        }),
        answerProceedings: async () => {
          throw new Error("simulated provider crash");
        },
      },
    );
    assert.equal(inlineError.status, 500);
    assert.match(
      cookiePairFromSetCookie(inlineError.headers.get("set-cookie")),
      /^klarantwort_verified=v1\.\d+\./,
    );
  } finally {
    await prisma.$disconnect();
  }
});
