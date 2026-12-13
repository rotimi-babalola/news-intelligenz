import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAccessRedirectPath,
  buildClearInviteCookieHeader,
  buildInviteCookieHeader,
  isSameOriginRequest,
  isSecureRequest,
  parseCookieValue,
  READER_INVITE_COOKIE,
  readAccessMode,
  requiresReaderInvite,
  sanitizeAccessNext,
} from "../src/reader/access-policy.js";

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
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "disabled" }), "disabled");
  assert.equal(readAccessMode({ READER_ACCESS_MODE: "bogus" }), "auto");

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
});
