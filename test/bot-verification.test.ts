import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildClearVerificationCookieHeader,
  buildVerificationCookieHeader,
  createVerificationBurstThrottle,
  DEFAULT_TURNSTILE_SITEVERIFY_URL,
  evaluatePageBotVerification,
  isTurnstileActive,
  READER_VERIFICATION_COOKIE,
  readBotVerificationConfig,
  signVerificationCookie,
  TURNSTILE_EXPECTED_ACTION,
  verifyTurnstileToken,
  verifyVerificationCookie,
  type ActiveBotVerificationConfig,
} from "../src/reader/bot-verification.js";

const ACTIVE_ENV = {
  READER_ACCESS_MODE: "public",
  TURNSTILE_SITE_KEY: "0x4AAAAAAAtestsitekey",
  TURNSTILE_SECRET_KEY: "0x4AAAAAAAtestsecretkey",
  TURNSTILE_EXPECTED_HOSTNAMES: "klarantwort.app, www.klarantwort.app",
  READER_VERIFICATION_SECRET: "super-secret-signing-key-at-least-32-bytes",
  READER_VERIFICATION_TTL_SECONDS: "1800",
};

function activeConfig(
  overrides: Partial<ActiveBotVerificationConfig> = {},
): ActiveBotVerificationConfig {
  const cfg = readBotVerificationConfig(ACTIVE_ENV);
  assert.equal(cfg.status, "active");
  return { ...cfg, ...overrides };
}

test("readBotVerificationConfig classifies inactive, bypassed, misconfigured, and active modes", () => {
  assert.deepEqual(readBotVerificationConfig({ READER_ACCESS_MODE: "auto" }), {
    status: "inactive",
  });
  assert.deepEqual(
    readBotVerificationConfig({ READER_ACCESS_MODE: "invite" }),
    { status: "inactive" },
  );
  assert.deepEqual(
    readBotVerificationConfig({ READER_ACCESS_MODE: "disabled" }),
    { status: "inactive" },
  );
  assert.deepEqual(
    readBotVerificationConfig({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: "1",
    }),
    { status: "bypassed" },
  );
  assert.deepEqual(
    readBotVerificationConfig({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: " TRUE ",
    }),
    { status: "bypassed" },
  );
  assert.equal(
    isTurnstileActive({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: "1",
    }),
    false,
  );

  const missing = readBotVerificationConfig({ READER_ACCESS_MODE: "public" });
  assert.equal(missing.status, "misconfigured");
  if (missing.status === "misconfigured") {
    assert.deepEqual(missing.missing, [
      "TURNSTILE_SITE_KEY",
      "TURNSTILE_SECRET_KEY",
      "TURNSTILE_EXPECTED_HOSTNAMES",
      "READER_VERIFICATION_SECRET",
    ]);
  }
  assert.equal(isTurnstileActive({ READER_ACCESS_MODE: "public" }), false);

  const badUrl = readBotVerificationConfig({
    ...ACTIVE_ENV,
    TURNSTILE_SITEVERIFY_URL: "http://evil.example/siteverify",
  });
  assert.equal(badUrl.status, "misconfigured");
  if (badUrl.status === "misconfigured") {
    assert.deepEqual(badUrl.missing, ["TURNSTILE_SITEVERIFY_URL"]);
  }

  const shortSecret = readBotVerificationConfig({
    ...ACTIVE_ENV,
    READER_VERIFICATION_SECRET: "too-short-secret",
  });
  assert.equal(shortSecret.status, "misconfigured");
  if (shortSecret.status === "misconfigured") {
    assert.deepEqual(shortSecret.missing, ["READER_VERIFICATION_SECRET"]);
  }

  const localUrl = readBotVerificationConfig({
    ...ACTIVE_ENV,
    TURNSTILE_SITEVERIFY_URL: "http://127.0.0.1:4567/siteverify",
  });
  assert.equal(localUrl.status, "active");
  if (localUrl.status === "active") {
    assert.equal(localUrl.siteverifyUrl, "http://127.0.0.1:4567/siteverify");
  }

  const active = readBotVerificationConfig(ACTIVE_ENV);
  assert.equal(active.status, "active");
  if (active.status === "active") {
    assert.equal(active.siteverifyUrl, DEFAULT_TURNSTILE_SITEVERIFY_URL);
    assert.equal(active.ttlSeconds, 1800);
    assert.deepEqual([...active.expectedHostnames].sort(), [
      "klarantwort.app",
      "www.klarantwort.app",
    ]);
  }
  assert.equal(isTurnstileActive(ACTIVE_ENV), true);
});

test("verification cookie signs version, expiry, and client key and rejects expired, tampered, wrong-secret, or cross-subnet cookies", () => {
  const config = activeConfig({ ttlSeconds: 600 });
  const nowMs = Date.parse("2026-12-29T10:00:00.000Z");

  const ipv4Cookie = signVerificationCookie("203.0.113.10", config, nowMs);
  assert.equal(
    verifyVerificationCookie(ipv4Cookie, "203.0.113.10", config, nowMs),
    true,
  );
  // Still valid 1 second before expiry.
  assert.equal(
    verifyVerificationCookie(
      ipv4Cookie,
      "203.0.113.10",
      config,
      nowMs + 599_000,
    ),
    true,
  );
  // Expired at exact expiry timestamp.
  assert.equal(
    verifyVerificationCookie(
      ipv4Cookie,
      "203.0.113.10",
      config,
      nowMs + 600_000,
    ),
    false,
  );
  // Cross-IP rejected.
  assert.equal(
    verifyVerificationCookie(ipv4Cookie, "203.0.113.11", config, nowMs),
    false,
  );
  // IPv6 /64 key matches across hosts normalized to the same /64 and rejects another /64.
  const ipv6Cookie = signVerificationCookie(
    "2001:0db8:abcd:0012::/64",
    config,
    nowMs,
  );
  assert.equal(
    verifyVerificationCookie(
      ipv6Cookie,
      "2001:0db8:abcd:0012::/64",
      config,
      nowMs,
    ),
    true,
  );
  assert.equal(
    verifyVerificationCookie(
      ipv6Cookie,
      "2001:0db8:abcd:0013::/64",
      config,
      nowMs,
    ),
    false,
  );
  // Tampered MAC / wrong version / wrong secret rejected.
  const [version, expires, mac] = ipv4Cookie.split(".");
  assert.equal(
    verifyVerificationCookie(
      `v2.${expires}.${mac}`,
      "203.0.113.10",
      config,
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyVerificationCookie(
      `${version}.${Number(expires) + 60}.${mac}`,
      "203.0.113.10",
      config,
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyVerificationCookie(
      ipv4Cookie,
      "203.0.113.10",
      { verificationSecret: "different-secret-value" },
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyVerificationCookie("garbage", "203.0.113.10", config, nowMs),
    false,
  );
  // Non-canonical base64url characters rejected even when Node's decoder would ignore them.
  assert.equal(
    verifyVerificationCookie(
      `${version}.${expires}.${mac}=`,
      "203.0.113.10",
      config,
      nowMs,
    ),
    false,
  );

  // Cookie header attributes.
  const httpsHeader = buildVerificationCookieHeader(ipv4Cookie, 1800, true);
  assert.equal(
    httpsHeader,
    `${READER_VERIFICATION_COOKIE}=${ipv4Cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800; Secure`,
  );
  const httpHeader = buildVerificationCookieHeader(ipv4Cookie, 1800, false);
  assert.ok(!httpHeader.includes("Secure"));
  assert.equal(
    buildClearVerificationCookieHeader(true),
    `${READER_VERIFICATION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
  );
});

test("verifyTurnstileToken posts form-urlencoded body with remoteip and enforces success, action, hostname, bounds, and fail-closed errors", async () => {
  const config = activeConfig();
  let seenUrl = "";
  let seenBody = "";
  let seenContentType = "";

  const ok = await verifyTurnstileToken({
    token: "valid-token",
    clientKey: "2001:0db8:abcd:0012::/64",
    config,
    fetchFn: async (url, init) => {
      seenUrl = url;
      seenBody = String(init.body);
      seenContentType = init.headers["Content-Type"] ?? "";
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            success: true,
            action: TURNSTILE_EXPECTED_ACTION,
            hostname: "klarantwort.app",
          }),
      };
    },
  });
  assert.deepEqual(ok, { ok: true });
  assert.equal(seenUrl, DEFAULT_TURNSTILE_SITEVERIFY_URL);
  assert.equal(seenContentType, "application/x-www-form-urlencoded");
  const params = new URLSearchParams(seenBody);
  assert.equal(params.get("secret"), config.secretKey);
  assert.equal(params.get("response"), "valid-token");
  assert.equal(params.get("remoteip"), "2001:0db8:abcd:0012::");

  // Explicit unmasked remoteIp takes precedence over masked /64 clientKey.
  let seenExplicitIp = "";
  const explicitOk = await verifyTurnstileToken({
    token: "valid-token",
    clientKey: "2001:0db8:abcd:0012::/64",
    remoteIp: "2001:db8:abcd:12::beef",
    config,
    fetchFn: async (_url, init) => {
      seenExplicitIp =
        new URLSearchParams(String(init.body)).get("remoteip") ?? "";
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            success: true,
            action: TURNSTILE_EXPECTED_ACTION,
            hostname: "klarantwort.app",
          }),
      };
    },
  });
  assert.deepEqual(explicitOk, { ok: true });
  assert.equal(seenExplicitIp, "2001:db8:abcd:12::beef");

  // Bounds reject empty, whitespace, and >2048 chars without fetching.
  let fetchCalled = false;
  const noFetch = async () => {
    fetchCalled = true;
    throw new Error("should not fetch");
  };
  for (const badToken of ["", "   ", "x".repeat(2049)]) {
    const res = await verifyTurnstileToken({
      token: badToken,
      clientKey: "203.0.113.10",
      config,
      fetchFn: noFetch,
    });
    assert.deepEqual(res, { ok: false, code: "verification_failed" });
  }
  assert.equal(fetchCalled, false);

  // Action mismatch, hostname mismatch, and success=false fail with verification_failed.
  for (const payload of [
    {
      success: false,
      action: TURNSTILE_EXPECTED_ACTION,
      hostname: "klarantwort.app",
    },
    { success: true, action: "wrong_action", hostname: "klarantwort.app" },
    {
      success: true,
      action: TURNSTILE_EXPECTED_ACTION,
      hostname: "evil.example",
    },
    {
      success: true,
      action: TURNSTILE_EXPECTED_ACTION,
      hostname: "localhost",
    },
  ]) {
    const res = await verifyTurnstileToken({
      token: "tok",
      clientKey: "203.0.113.10",
      config,
      fetchFn: async () => ({
        status: 200,
        text: async () => JSON.stringify(payload),
      }),
    });
    assert.deepEqual(res, { ok: false, code: "verification_failed" });
  }

  // Non-2xx, 3xx redirect, invalid JSON, timeout, and network error fail closed with verification_unavailable.
  for (const fetchFn of [
    async () => ({ status: 500, text: async () => "{}" }),
    async () => ({ status: 302, text: async () => "" }),
    async () => ({ status: 200, text: async () => "not-json" }),
    async () => {
      const err = new Error("timeout");
      err.name = "TimeoutError";
      throw err;
    },
    async () => {
      throw new Error("ECONNRESET");
    },
  ]) {
    const res = await verifyTurnstileToken({
      token: "tok",
      clientKey: "203.0.113.10",
      config,
      fetchFn,
    });
    assert.deepEqual(res, { ok: false, code: "verification_unavailable" });
  }
});

test("createVerificationBurstThrottle enforces rolling per-client burst window", () => {
  const throttle = createVerificationBurstThrottle({ windowMs: 60_000 });
  assert.deepEqual(throttle.tryConsume("ip1", { nowMs: 1_000, limit: 2 }), {
    allowed: true,
  });
  assert.deepEqual(throttle.tryConsume("ip1", { nowMs: 2_000, limit: 2 }), {
    allowed: true,
  });
  const blocked = throttle.tryConsume("ip1", { nowMs: 3_000, limit: 2 });
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.retryAfterSeconds, 58);
  }
  assert.deepEqual(throttle.tryConsume("ip2", { nowMs: 3_000, limit: 2 }), {
    allowed: true,
  });
  assert.deepEqual(throttle.tryConsume("ip1", { nowMs: 61_001, limit: 2 }), {
    allowed: true,
  });
});

test("evaluatePageBotVerification returns not_required, unavailable, required, or verified with zero DB access", () => {
  const nowMs = Date.parse("2026-12-29T12:00:00.000Z");
  const config = activeConfig({ ttlSeconds: 600 });

  for (const env of [
    { READER_ACCESS_MODE: "auto" },
    { READER_ACCESS_MODE: "invite" },
    { READER_ACCESS_MODE: "disabled" },
    { READER_ACCESS_MODE: "public", READER_BOT_VERIFICATION_BYPASS: "1" },
  ]) {
    assert.deepEqual(
      evaluatePageBotVerification(
        new Headers({ "x-forwarded-for": "203.0.113.10" }),
        env,
        nowMs,
      ),
      { status: "not_required" },
    );
  }

  assert.deepEqual(
    evaluatePageBotVerification(
      new Headers({ "x-forwarded-for": "203.0.113.10" }),
      { READER_ACCESS_MODE: "public" },
      nowMs,
    ),
    { status: "unavailable" },
  );

  // Missing, malformed, expired, tampered, and wrong-IP/subnet cookies require verification.
  const validIpv4 = signVerificationCookie("203.0.113.10", config, nowMs);
  const validIpv6 = signVerificationCookie(
    "2001:0db8:abcd:0012::/64",
    config,
    nowMs,
  );
  for (const [label, cookie, ip, checkTime] of [
    ["missing", undefined, "203.0.113.10", nowMs],
    ["malformed", "not-a-cookie", "203.0.113.10", nowMs],
    ["expired", validIpv4, "203.0.113.10", nowMs + 600_000],
    ["tampered", `${validIpv4.slice(0, -1)}A`, "203.0.113.10", nowMs],
    ["wrong-ipv4", validIpv4, "203.0.113.11", nowMs],
    ["wrong-ipv6-subnet", validIpv6, "2001:db8:abcd:13::1", nowMs],
  ] as const) {
    assert.deepEqual(
      evaluatePageBotVerification(
        new Headers({
          "x-forwarded-for": ip,
          ...(cookie
            ? { cookie: `${READER_VERIFICATION_COOKIE}=${cookie}` }
            : {}),
        }),
        ACTIVE_ENV,
        checkTime,
      ),
      {
        status: "required",
        siteKey: config.siteKey,
        action: TURNSTILE_EXPECTED_ACTION,
      },
      label,
    );
  }

  // Valid cookie matching IPv4 or IPv6 /64 returns verified.
  assert.deepEqual(
    evaluatePageBotVerification(
      new Headers({
        "x-forwarded-for": "203.0.113.10",
        cookie: `${READER_VERIFICATION_COOKIE}=${validIpv4}`,
      }),
      ACTIVE_ENV,
      nowMs + 599_000,
    ),
    {
      status: "verified",
      siteKey: config.siteKey,
      action: TURNSTILE_EXPECTED_ACTION,
    },
  );
  assert.deepEqual(
    evaluatePageBotVerification(
      new Headers({
        "x-forwarded-for": "2001:db8:abcd:12::beef",
        cookie: `${READER_VERIFICATION_COOKIE}=${validIpv6}`,
      }),
      ACTIVE_ENV,
      nowMs,
    ),
    {
      status: "verified",
      siteKey: config.siteKey,
      action: TURNSTILE_EXPECTED_ACTION,
    },
  );
});
