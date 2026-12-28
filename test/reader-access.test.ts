import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as accessPost } from "../app/api/access/route.js";
import {
  buildAccessRedirectPath,
  buildCanonicalRedirectUrl,
  buildClearInviteCookieHeader,
  buildInviteCookieHeader,
  evaluatePreDbAccess,
  isLocalRequest,
  isSameOriginRequest,
  isSecureRequest,
  parseCookieValue,
  READER_INVITE_COOKIE,
  readAccessMode,
  readerAccessErrorJson,
  readRedirectOrigin,
  requiresReaderInvite,
  sanitizeAccessNext,
} from "../src/reader/access-policy.js";
import {
  createBurstThrottle,
  createUnlockThrottle,
  unlockClientKey,
} from "../src/reader/access-throttle.js";
import { streamedRequest, withEnv } from "./reader-test-helpers.js";

test("sanitizeAccessNext permits only safe relative landing and /ask paths", () => {
  assert.equal(sanitizeAccessNext(undefined), "/");
  assert.equal(sanitizeAccessNext(""), "/");
  assert.equal(sanitizeAccessNext("/"), "/");
  assert.equal(
    sanitizeAccessNext("/ask?q=housing+costs&l=en&p=339930"),
    "/ask?q=housing+costs&l=en&p=339930",
  );
  assert.equal(sanitizeAccessNext("/ask?q=test#section"), "/ask?q=test");

  for (const unsafe of [
    "https://evil.example/ask",
    "http://evil.example/",
    "//evil.example/ask",
    "/\\evil.example",
    "/access",
    "/access?next=/",
    "/api/select",
    "/admin",
    "/source/step/123",
    "javascript:alert(1)",
    "/ask\r\nSet-Cookie: bad=1",
  ]) {
    assert.equal(sanitizeAccessNext(unsafe), "/", unsafe);
  }
});

test("buildAccessRedirectPath preserves safe /ask targets and omits redundant next=/", () => {
  assert.equal(buildAccessRedirectPath("/", ""), "/access");
  assert.equal(
    buildAccessRedirectPath("/ask", "?q=grid+charges&l=en"),
    "/access?next=%2Fask%3Fq%3Dgrid%2Bcharges%26l%3Den",
  );
  assert.equal(buildAccessRedirectPath("/admin", ""), "/access");
});

test("readAccessMode and requiresReaderInvite govern local vs deployed hosts and block X-Forwarded-Host spoofing", () => {
  assert.equal(readAccessMode({}), "auto");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "invite" }), "invite");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "public" }), "public");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: " PUBLIC " }), "public");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "disabled" }), "disabled");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "bogus" }), "auto");

  assert.equal(
    requiresReaderInvite(new Headers({ host: "klarantwort.app" }), "public"),
    false,
  );
  assert.equal(
    requiresReaderInvite(new Headers({ host: "127.0.0.1:3000" }), "public"),
    false,
  );
  assert.equal(requiresReaderInvite(new Headers(), "public"), false);
  assert.deepEqual(
    evaluatePreDbAccess(new Headers({ host: "klarantwort.app" }), "public"),
    { status: "allowed", inviteId: null },
  );
  assert.deepEqual(
    evaluatePreDbAccess(
      new Headers({ host: "klarantwort.app" }),
      "public",
      "burst",
    ),
    { status: "check_global_quota" },
  );
  assert.deepEqual(
    evaluatePreDbAccess(
      new Headers({ host: "klarantwort.app" }),
      "public",
      "question",
    ),
    { status: "check_global_quota" },
  );
  assert.deepEqual(
    evaluatePreDbAccess(new Headers({ host: "klarantwort.app" }), "disabled"),
    { status: "service_paused" },
  );

  assert.equal(
    requiresReaderInvite(new Headers({ host: "127.0.0.1:3000" }), "auto"),
    false,
  );
  assert.equal(
    requiresReaderInvite(new Headers({ host: "localhost:3000" }), "auto"),
    false,
  );
  assert.equal(
    requiresReaderInvite(new Headers({ host: "preview.example.org" }), "auto"),
    true,
  );
  // Spoofing X-Forwarded-Host to localhost on a non-local Host must still require an invite.
  assert.equal(
    requiresReaderInvite(
      new Headers({
        host: "preview.example.org",
        "x-forwarded-host": "localhost:3000",
      }),
      "auto",
    ),
    true,
  );
  assert.equal(
    requiresReaderInvite(new Headers({ host: "127.0.0.1:3000" }), "invite"),
    true,
  );
  assert.equal(
    requiresReaderInvite(new Headers({ host: "localhost:3000" }), "invite"),
    true,
  );
  // Missing Host header fails closed rather than inheriting local privileges.
  assert.equal(isLocalRequest(new Headers()), false);
  assert.equal(
    isLocalRequest(new Headers({ "x-forwarded-host": "preview.example.org" })),
    false,
  );
  assert.equal(requiresReaderInvite(new Headers(), "auto"), true);
});

test("cookie helpers round-trip tokens and toggle Secure from request protocol", () => {
  const token = "a".repeat(43);
  const insecure = buildInviteCookieHeader(token, false);
  assert.ok(insecure.includes(`${READER_INVITE_COOKIE}=${token}`));
  assert.ok(insecure.includes("HttpOnly"));
  assert.ok(insecure.includes("SameSite=Lax"));
  assert.equal(insecure.includes("Secure"), false);

  const secure = buildInviteCookieHeader(token, true);
  assert.ok(secure.includes("; Secure"));

  const cleared = buildClearInviteCookieHeader(true);
  assert.ok(cleared.includes(`${READER_INVITE_COOKIE}=;`));
  assert.ok(cleared.includes("Max-Age=0"));
  assert.ok(cleared.includes("Secure"));

  assert.equal(
    parseCookieValue(
      `other=1; ${READER_INVITE_COOKIE}=${token}; theme=dark`,
      READER_INVITE_COOKIE,
    ),
    token,
  );
  assert.equal(parseCookieValue("other=1", READER_INVITE_COOKIE), undefined);

  assert.equal(
    isSecureRequest(
      "http://0.0.0.0:10000/api/access",
      new Headers({ "x-forwarded-proto": "https" }),
    ),
    true,
  );
  assert.equal(
    isSecureRequest("https://preview.example.org/api/access", new Headers()),
    true,
  );
  assert.equal(
    isSecureRequest("http://127.0.0.1:3000/api/access", new Headers()),
    false,
  );
});

test("isSameOriginRequest accepts localhost and reverse-proxied HTTPS origins and rejects scheme or host mismatches", () => {
  const localJson = new Request("http://localhost:3000/api/select", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin: "http://localhost:3000",
      "content-type": "application/json",
    },
  });
  assert.equal(isSameOriginRequest(localJson), true);

  // Direct HTTPS request must reject a downgraded http:// Origin.
  const directHttpsDowngraded = new Request(
    "https://klarantwort.onrender.com/api/select",
    {
      method: "POST",
      headers: {
        host: "klarantwort.onrender.com",
        origin: "http://klarantwort.onrender.com",
        "content-type": "application/json",
      },
    },
  );
  assert.equal(isSameOriginRequest(directHttpsDowngraded), false);

  const proxiedHttps = new Request("http://0.0.0.0:10000/api/select", {
    method: "POST",
    headers: {
      host: "0.0.0.0:10000",
      "x-forwarded-host": "klarantwort.onrender.com, internal.proxy",
      "x-forwarded-proto": "https, http",
      origin: "https://klarantwort.onrender.com",
      "content-type": "application/json; charset=utf-8",
    },
  });
  assert.equal(isSameOriginRequest(proxiedHttps), true);

  const proxiedWrongScheme = new Request("http://0.0.0.0:10000/api/select", {
    method: "POST",
    headers: {
      host: "0.0.0.0:10000",
      "x-forwarded-host": "klarantwort.onrender.com",
      "x-forwarded-proto": "https",
      origin: "http://klarantwort.onrender.com",
      "content-type": "application/json",
    },
  });
  assert.equal(isSameOriginRequest(proxiedWrongScheme), false);

  const formPost = new Request("https://klarantwort.onrender.com/api/access", {
    method: "POST",
    headers: {
      host: "klarantwort.onrender.com",
      origin: "https://klarantwort.onrender.com",
      "content-type": "application/x-www-form-urlencoded",
    },
  });
  assert.equal(isSameOriginRequest(formPost), false);
  assert.equal(
    isSameOriginRequest(formPost, { allowFormContentType: true }),
    true,
  );

  const foreignForm = new Request(
    "https://klarantwort.onrender.com/api/access",
    {
      method: "POST",
      headers: {
        host: "klarantwort.onrender.com",
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
      },
    },
  );
  assert.equal(
    isSameOriginRequest(foreignForm, { allowFormContentType: true }),
    false,
  );

  // Spoofed X-Forwarded-Host on a public Host is ignored.
  const spoofedForwarded = new Request(
    "https://klarantwort.onrender.com/api/select",
    {
      method: "POST",
      headers: {
        host: "klarantwort.onrender.com",
        "x-forwarded-host": "evil.example",
        origin: "https://evil.example",
        "content-type": "application/json",
      },
    },
  );
  assert.equal(isSameOriginRequest(spoofedForwarded), false);
});

test("unlock throttle isolates per-client limits, preserves active keys under FIFO eviction, and scopes global flood protection to DB misses", () => {
  assert.equal(
    unlockClientKey(
      new Headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.9" }),
    ),
    "203.0.113.9",
  );
  assert.equal(
    unlockClientKey(new Headers({ "x-real-ip": "203.0.113.7" })),
    "203.0.113.7",
  );
  assert.equal(unlockClientKey(new Headers()), "local");

  const throttle = createUnlockThrottle({
    windowMs: 60_000,
    maxPerClient: 2,
    maxGlobalDbMisses: 3,
    maxKeys: 3,
  });

  // Format-invalid failures throttle the offending client without tripping
  // the global DB-miss ceiling for other legitimate readers.
  assert.equal(
    throttle.recordFailure("ip-a", { nowMs: 1_000, dbChecked: false }),
    false,
  );
  assert.equal(
    throttle.recordFailure("ip-a", { nowMs: 1_001, dbChecked: false }),
    true,
  );
  assert.equal(throttle.isThrottled("ip-a", { nowMs: 1_002 }), true);
  assert.equal(
    throttle.isThrottled("ip-b", { nowMs: 1_002, checkGlobal: true }),
    false,
  );

  // Clearing a client resets only that client, and window expiry lifts throttle.
  throttle.clear("ip-a");
  assert.equal(throttle.isThrottled("ip-a", { nowMs: 1_003 }), false);

  // FIFO eviction drops the oldest entry rather than wiping all throttled keys.
  throttle.recordFailure("oldest", { nowMs: 2_000, dbChecked: false });
  throttle.recordFailure("attacker", { nowMs: 2_001, dbChecked: false });
  throttle.recordFailure("attacker", { nowMs: 2_002, dbChecked: false });
  throttle.recordFailure("third", { nowMs: 2_003, dbChecked: false });
  throttle.recordFailure("fourth", { nowMs: 2_004, dbChecked: false });
  assert.equal(throttle.isThrottled("attacker", { nowMs: 2_005 }), true);

  // Global DB-miss ceiling engages only when dbChecked misses reach the cap
  // and clears once the window expires.
  assert.equal(
    throttle.recordFailure("g1", { nowMs: 10_000, dbChecked: true }),
    false,
  );
  assert.equal(
    throttle.recordFailure("g2", { nowMs: 10_001, dbChecked: true }),
    false,
  );
  assert.equal(
    throttle.recordFailure("g3", { nowMs: 10_002, dbChecked: true }),
    true,
  );
  assert.equal(
    throttle.isThrottled("fresh-ip", { nowMs: 10_003, checkGlobal: true }),
    true,
  );
  assert.equal(
    throttle.isThrottled("fresh-ip", { nowMs: 70_000, checkGlobal: true }),
    false,
  );
});

test("readRedirectOrigin accepts only http/https origins and strips paths", () => {
  assert.equal(readRedirectOrigin({}), null);
  assert.equal(readRedirectOrigin({ REDIRECT_TO_ORIGIN: "   " }), null);
  assert.equal(readRedirectOrigin({ REDIRECT_TO_ORIGIN: "not-a-url" }), null);
  assert.equal(
    readRedirectOrigin({ REDIRECT_TO_ORIGIN: "javascript:alert(1)" }),
    null,
  );
  assert.equal(
    readRedirectOrigin({ REDIRECT_TO_ORIGIN: "https://klarantwort.app/" }),
    "https://klarantwort.app",
  );
  assert.equal(
    readRedirectOrigin({
      REDIRECT_TO_ORIGIN: "https://klarantwort.app/some/path?x=1",
    }),
    "https://klarantwort.app",
  );
});

test("buildCanonicalRedirectUrl redirects other origins, avoids self-loops, and sanitizes paths", () => {
  const env = { REDIRECT_TO_ORIGIN: "https://klarantwort.app" };

  // Direct Render request preserves path and query string.
  const direct = buildCanonicalRedirectUrl(
    "/ask",
    "?q=grid+charges&l=en",
    "https://klarantwort.onrender.com/ask?q=grid+charges&l=en",
    new Headers({ host: "klarantwort.onrender.com" }),
    env,
  );
  assert.equal(
    direct?.toString(),
    "https://klarantwort.app/ask?q=grid+charges&l=en",
  );

  // Reverse-proxied internal bind host uses X-Forwarded-Host.
  const proxied = buildCanonicalRedirectUrl(
    "/source/step/701888",
    "",
    "http://0.0.0.0:10000/source/step/701888",
    new Headers({
      host: "0.0.0.0:10000",
      "x-forwarded-host": "klarantwort.onrender.com",
      "x-forwarded-proto": "https",
    }),
    env,
  );
  assert.equal(
    proxied?.toString(),
    "https://klarantwort.app/source/step/701888",
  );

  // Already on the target origin (including explicit default port or proxied) -> no redirect.
  assert.equal(
    buildCanonicalRedirectUrl(
      "/",
      "",
      "https://klarantwort.app/",
      new Headers({ host: "klarantwort.app" }),
      env,
    ),
    null,
  );
  assert.equal(
    buildCanonicalRedirectUrl(
      "/",
      "",
      "https://klarantwort.app:443/",
      new Headers({ host: "klarantwort.app:443" }),
      env,
    ),
    null,
  );
  assert.equal(
    buildCanonicalRedirectUrl(
      "/",
      "",
      "http://0.0.0.0:10000/",
      new Headers({
        host: "0.0.0.0:10000",
        "x-forwarded-host": "klarantwort.app",
        "x-forwarded-proto": "https",
      }),
      env,
    ),
    null,
  );

  // Different scheme on the same hostname still redirects to HTTPS.
  const httpUpgrade = buildCanonicalRedirectUrl(
    "/ask",
    "?q=test",
    "http://klarantwort.app/ask?q=test",
    new Headers({ host: "klarantwort.app" }),
    env,
  );
  assert.equal(httpUpgrade?.toString(), "https://klarantwort.app/ask?q=test");

  // Spoofed X-Forwarded-Host matching the target cannot bypass the redirect on a retired public Host.
  const spoofedHost = buildCanonicalRedirectUrl(
    "/ask",
    "?q=test",
    "https://klarantwort.onrender.com/ask?q=test",
    new Headers({
      host: "klarantwort.onrender.com",
      "x-forwarded-host": "klarantwort.app",
      "x-forwarded-proto": "https",
    }),
    env,
  );
  assert.equal(spoofedHost?.toString(), "https://klarantwort.app/ask?q=test");

  // Malformed search does not fail open or escape the target origin.
  const malformedSearch = buildCanonicalRedirectUrl(
    "/",
    "/evil.example",
    "https://klarantwort.onrender.com/",
    new Headers({ host: "klarantwort.onrender.com" }),
    env,
  );
  assert.equal(malformedSearch?.toString(), "https://klarantwort.app/");

  // Unsafe path falls back to / and drops search.
  const sanitized = buildCanonicalRedirectUrl(
    "//evil.example",
    "?x=1",
    "https://klarantwort.onrender.com//evil.example?x=1",
    new Headers({ host: "klarantwort.onrender.com" }),
    env,
  );
  assert.equal(sanitized?.toString(), "https://klarantwort.app/");

  // Unset env returns null.
  assert.equal(
    buildCanonicalRedirectUrl(
      "/",
      "",
      "https://klarantwort.onrender.com/",
      new Headers({ host: "klarantwort.onrender.com" }),
      {},
    ),
    null,
  );
});

test("readerAccessErrorJson avoids preview-only wording and numeric limit disclosure", () => {
  for (const code of ["rate_limited", "service_paused"] as const) {
    const { body } = readerAccessErrorJson(code);
    assert.doesNotMatch(body.error.message, /preview|vorschau/i, code);
    assert.doesNotMatch(body.error.message, /\d/, code);
  }
});

test("createBurstThrottle enforces per-client and global caps, handles clock skew, and evicts FIFO", () => {
  const throttle = createBurstThrottle({ windowMs: 60_000, maxKeys: 3 });

  // Per-client cap blocks client A without inflating global count or blocking client B.
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 10_000,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    true,
  );
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 10_001,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    true,
  );
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 10_002,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    false,
  );
  // Global count is still 2, so ip-b gets the 3rd global slot.
  assert.equal(
    throttle.tryConsume("ip-b", {
      nowMs: 10_003,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    true,
  );
  // Global cap (3) now blocks a fresh client.
  assert.equal(
    throttle.tryConsume("ip-c", {
      nowMs: 10_004,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    false,
  );

  // Rolling window expiry resets both client and global counters.
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 70_000,
      maxPerClient: 2,
      maxGlobal: 3,
    }),
    true,
  );

  // Backward clock jump resets the window cleanly instead of sticking open/closed.
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 5_000,
      maxPerClient: 1,
      maxGlobal: 2,
    }),
    true,
  );
  assert.equal(
    throttle.tryConsume("ip-a", {
      nowMs: 5_001,
      maxPerClient: 1,
      maxGlobal: 2,
    }),
    false,
  );

  // FIFO eviction drops the oldest key while preserving active throttled keys.
  const fifo = createBurstThrottle({ windowMs: 60_000, maxKeys: 3 });
  assert.equal(
    fifo.tryConsume("oldest", { nowMs: 1_000, maxPerClient: 1, maxGlobal: 10 }),
    true,
  );
  assert.equal(
    fifo.tryConsume("attacker", {
      nowMs: 1_001,
      maxPerClient: 1,
      maxGlobal: 10,
    }),
    true,
  );
  assert.equal(
    fifo.tryConsume("third", { nowMs: 1_002, maxPerClient: 1, maxGlobal: 10 }),
    true,
  );
  assert.equal(
    fifo.tryConsume("fourth", { nowMs: 1_003, maxPerClient: 1, maxGlobal: 10 }),
    true,
  );
  assert.equal(
    fifo.tryConsume("attacker", {
      nowMs: 1_004,
      maxPerClient: 1,
      maxGlobal: 10,
    }),
    false,
  );
});

test("POST /api/access rejects >16 KB JSON and form payloads with 413 and pauses JSON before body parsing", async (t) => {
  withEnv(t, { DATABASE_URL: undefined, READER_ACCESS_MODE: "public" });

  const jsonDeclared = await accessPost(
    new Request("http://localhost:3000/api/access", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        "content-length": "20000",
      },
      body: JSON.stringify({ code: "short" }),
    }),
  );
  assert.equal(jsonDeclared.status, 413);
  assert.deepEqual(await jsonDeclared.json(), {
    error: { code: "invalid_request", message: "Request body is too large." },
  });

  const jsonStreamed = await accessPost(
    streamedRequest(
      "http://localhost:3000/api/access",
      JSON.stringify({ code: "x".repeat(17_000) }),
      {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
    ),
  );
  assert.equal(jsonStreamed.status, 413);

  const formDeclared = await accessPost(
    new Request("http://localhost:3000/api/access", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/x-www-form-urlencoded",
        "content-length": "20000",
      },
      body: "code=short",
    }),
  );
  assert.equal(formDeclared.status, 413);

  const formStreamed = await accessPost(
    streamedRequest(
      "http://localhost:3000/api/access",
      `code=${"x".repeat(17_000)}`,
      {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/x-www-form-urlencoded",
      },
    ),
  );
  assert.equal(formStreamed.status, 413);

  // When disabled, JSON POST short-circuits with 503 before reading the body.
  withEnv(t, { READER_ACCESS_MODE: "disabled" });
  const pausedJson = await accessPost(
    streamedRequest(
      "http://localhost:3000/api/access",
      JSON.stringify({ code: "x".repeat(20_000) }),
      {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
    ),
  );
  assert.equal(pausedJson.status, 503);
  const pausedBody = (await pausedJson.json()) as { error: { code: string } };
  assert.equal(pausedBody.error.code, "service_paused");
});
