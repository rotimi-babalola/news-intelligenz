import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server.js";
import { classifyRoute, proxy } from "../proxy.js";
import { READER_INVITE_COOKIE } from "../src/reader/access-policy.js";
import { mayGenerateAnswer } from "../src/reader/request-gate.js";

const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name] ?? null,
});

const VALID_TOKEN = "a".repeat(43);

function makeProxyRequest(
  path: string,
  {
    host,
    method = "GET",
    cookie,
  }: { host: string; method?: string; cookie?: string },
) {
  return new NextRequest(`http://${host}${path}`, {
    method,
    headers: {
      host,
      ...(cookie ? { cookie } : {}),
    },
  });
}

test("a document navigation, a client route fetch and a headerless client may generate", () => {
  assert.equal(mayGenerateAnswer(headers({})), true);
  assert.equal(
    mayGenerateAnswer(headers({ "sec-fetch-dest": "document" })),
    true,
  );
  // Next hides the rsc header, so this is all a client route fetch leaves.
  assert.equal(mayGenerateAnswer(headers({ "sec-fetch-dest": "empty" })), true);
});

test("a subresource load may not generate", () => {
  for (const dest of ["image", "iframe", "script", "style"])
    assert.equal(mayGenerateAnswer(headers({ "sec-fetch-dest": dest })), false);
});

test("cited source routes resolve publicly for GET and HEAD without an invite or admin session", () => {
  const routes = [
    "/source/step/701888",
    "/source/proceeding/339848",
    "/source/document/291709?page=1&step=701888",
  ];
  for (const host of ["localhost:3000", "reader.example.org"]) {
    for (const method of ["GET", "HEAD"]) {
      for (const route of routes) {
        const response = proxy(makeProxyRequest(route, { host, method }));
        assert.notEqual(response.status, 403, `${method} ${route} on ${host}`);
        assert.notEqual(response.status, 302, `${method} ${route} on ${host}`);
        assert.ok(
          response.headers.get("content-security-policy"),
          `missing CSP on ${route}`,
        );
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
        assert.equal(response.headers.get("referrer-policy"), "same-origin");
      }
    }
  }
});

test("route classification cleanly separates public sources, reader access, reader app, and operator routes", () => {
  assert.equal(
    classifyRoute("/source/step/701888", "GET"),
    "public-reader-source",
  );
  assert.equal(
    classifyRoute("/source/proceeding/339848", "HEAD"),
    "public-reader-source",
  );
  assert.equal(
    classifyRoute("/source/document/291709", "GET"),
    "public-reader-source",
  );
  assert.equal(classifyRoute("/source/step/701888", "POST"), "operator-only");
  assert.equal(classifyRoute("/source/step/abc", "GET"), "operator-only");

  assert.equal(classifyRoute("/access", "GET"), "reader-access");
  assert.equal(classifyRoute("/access", "HEAD"), "reader-access");
  assert.equal(classifyRoute("/api/access", "POST"), "reader-access");
  assert.equal(classifyRoute("/api/access", "DELETE"), "reader-access");
  assert.equal(classifyRoute("/api/access", "GET"), "operator-only");
  assert.equal(classifyRoute("/api/verify-human", "POST"), "reader-access");
  assert.equal(classifyRoute("/api/verify-human", "GET"), "operator-only");

  for (const path of [
    "/",
    "/ask",
    "/api/ask",
    "/api/ask/follow-up",
    "/api/select",
  ]) {
    assert.equal(classifyRoute(path, "GET"), "reader-app", path);
  }

  for (const path of [
    "/api/collect",
    "/api/drain",
    "/admin",
    "/prototype/x",
    "/ask/fixtures/supported",
  ]) {
    assert.equal(classifyRoute(path, "GET"), "operator-only", path);
  }
});

test("non-numeric source paths and non-read methods stay blocked outside localhost", () => {
  for (const path of [
    "/source/step/abc",
    "/source/proceeding/not-a-number",
    "/source/document/12x",
  ]) {
    const response = proxy(
      makeProxyRequest(path, { host: "reader.example.org" }),
    );
    assert.equal(response.status, 403, `GET ${path}`);
  }
  for (const method of ["POST", "PUT", "DELETE"]) {
    const response = proxy(
      makeProxyRequest("/source/step/701888", {
        host: "reader.example.org",
        method,
      }),
    );
    assert.equal(response.status, 403, `${method} /source/step/701888`);
  }
});

test("operator, admin, and fixture routes stay 403 outside localhost even with a valid reader invite cookie", () => {
  const operatorRoutes = [
    "/api/collect",
    "/api/collect-dip",
    "/api/drain",
    "/api/drain-documents",
    "/api/verify",
    "/api/documents/291709",
    "/api/document-references",
    "/api/search-dip",
    "/api/review-search-candidate",
    "/prototype/ask-answer",
    "/ask/fixtures/supported",
    "/admin",
  ];
  for (const route of operatorRoutes) {
    const response = proxy(
      makeProxyRequest(route, {
        host: "reader.example.org",
        cookie: `${READER_INVITE_COOKIE}=${VALID_TOKEN}`,
      }),
    );
    assert.equal(response.status, 403, `GET ${route} should be blocked`);
  }
});

test("reader access routes are reachable on non-local hosts without an invite cookie", () => {
  for (const [route, method] of [
    ["/access", "GET"],
    ["/access", "HEAD"],
    ["/api/access", "POST"],
    ["/api/access", "DELETE"],
  ] as const) {
    const response = proxy(
      makeProxyRequest(route, { host: "reader.example.org", method }),
    );
    assert.notEqual(response.status, 403, `${method} ${route}`);
    assert.notEqual(response.status, 401, `${method} ${route}`);
    assert.notEqual(response.status, 302, `${method} ${route}`);
  }
});

test("reader app routes redirect unauthenticated page requests to /access and return 401 on API routes outside localhost", async () => {
  const home = proxy(makeProxyRequest("/", { host: "reader.example.org" }));
  assert.equal(home.status, 302);
  assert.equal(
    home.headers.get("location"),
    "http://reader.example.org/access",
  );
  assert.equal(home.headers.get("x-robots-tag"), "noindex, nofollow");

  // Spoofing X-Forwarded-Host to localhost or an attacker host cannot bypass
  // the gate, hijack the redirect origin, or crash middleware with Invalid URL.
  for (const forwardedHost of [
    "localhost:3000",
    "evil.example",
    "bad host/with spaces",
  ]) {
    const spoofed = proxy(
      new NextRequest("http://reader.example.org/", {
        headers: {
          host: "reader.example.org",
          "x-forwarded-host": forwardedHost,
        },
      }),
    );
    assert.equal(spoofed.status, 302, forwardedHost);
    assert.equal(
      spoofed.headers.get("location"),
      "http://reader.example.org/access",
      forwardedHost,
    );
  }

  // Malformed X-Forwarded-Host even on an internal bind host never crashes.
  const malformedForwarded = proxy(
    new NextRequest("http://0.0.0.0:10000/", {
      headers: {
        host: "0.0.0.0:10000",
        "x-forwarded-host": "evil.example/phish?x=1",
      },
    }),
  );
  assert.equal(malformedForwarded.status, 302);
  assert.equal(
    malformedForwarded.headers.get("location"),
    "http://0.0.0.0:10000/access",
  );

  // Missing Host header fails closed on both operator and reader routes.
  const noHostOperator = proxy(
    new NextRequest("http://reader.example.org/api/collect"),
  );
  assert.equal(noHostOperator.status, 403);
  const noHostReader = proxy(new NextRequest("http://reader.example.org/"));
  assert.equal(noHostReader.status, 302);
  assert.equal(
    noHostReader.headers.get("location"),
    "http://reader.example.org/access",
  );

  // Reverse-proxied HTTPS request on internal bind address redirects to the
  // validated public HTTPS origin and preserves the /ask target.
  const proxiedAsk = proxy(
    new NextRequest("http://0.0.0.0:10000/ask?q=grid+charges&l=en", {
      headers: {
        host: "0.0.0.0:10000",
        "x-forwarded-host": "klarantwort.onrender.com",
        "x-forwarded-proto": "https",
      },
    }),
  );
  assert.equal(proxiedAsk.status, 302);
  assert.equal(
    proxiedAsk.headers.get("location"),
    "https://klarantwort.onrender.com/access?next=%2Fask%3Fq%3Dgrid%2Bcharges%26l%3Den",
  );

  const ask = proxy(
    makeProxyRequest("/ask?q=grid+charges&l=en", {
      host: "reader.example.org",
    }),
  );
  assert.equal(ask.status, 302);
  assert.equal(
    ask.headers.get("location"),
    "http://reader.example.org/access?next=%2Fask%3Fq%3Dgrid%2Bcharges%26l%3Den",
  );

  for (const apiRoute of ["/api/ask", "/api/ask/follow-up", "/api/select"]) {
    const denied = proxy(
      makeProxyRequest(apiRoute, {
        host: "reader.example.org",
        method: "POST",
      }),
    );
    assert.equal(denied.status, 401, apiRoute);
    const body = (await denied.json()) as { error: { code: string } };
    assert.equal(body.error.code, "unauthorized");
  }

  // With a syntactically valid cookie, the proxy lets reader routes reach server DB verification.
  for (const route of ["/", "/ask?q=test", "/api/select"]) {
    const allowed = proxy(
      makeProxyRequest(route, {
        host: "reader.example.org",
        cookie: `${READER_INVITE_COOKIE}=${VALID_TOKEN}`,
      }),
    );
    assert.notEqual(allowed.status, 302, route);
    assert.notEqual(allowed.status, 401, route);
    assert.notEqual(allowed.status, 403, route);
  }

  // Loopback auto mode remains open without an invite cookie.
  for (const route of ["/", "/ask?q=test", "/api/select"]) {
    const local = proxy(makeProxyRequest(route, { host: "127.0.0.1:3000" }));
    assert.notEqual(local.status, 302, route);
    assert.notEqual(local.status, 401, route);
    assert.notEqual(local.status, 403, route);
  }
});

test("READER_ACCESS_MODE=invite enforces the invite gate on localhost too", (t) => {
  const previous = process.env.READER_ACCESS_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.READER_ACCESS_MODE;
    else process.env.READER_ACCESS_MODE = previous;
  });
  process.env.READER_ACCESS_MODE = "invite";

  const home = proxy(makeProxyRequest("/", { host: "127.0.0.1:3000" }));
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "http://127.0.0.1:3000/access");

  const api = proxy(
    makeProxyRequest("/api/select", { host: "127.0.0.1:3000", method: "POST" }),
  );
  assert.equal(api.status, 401);
});

test("read-only reader pages reject non-GET/HEAD methods with 405", () => {
  for (const host of ["127.0.0.1:3000", "reader.example.org"]) {
    for (const path of ["/", "/ask"]) {
      const response = proxy(makeProxyRequest(path, { host, method: "POST" }));
      assert.equal(response.status, 405, `POST ${path} on ${host}`);
      assert.equal(response.headers.get("allow"), "GET, HEAD");
    }
  }
});

test("READER_ACCESS_MODE=disabled pauses reader APIs with 503 while leaving /source routes online", async (t) => {
  const previous = process.env.READER_ACCESS_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.READER_ACCESS_MODE;
    else process.env.READER_ACCESS_MODE = previous;
  });
  process.env.READER_ACCESS_MODE = "disabled";

  for (const apiRoute of ["/api/select", "/api/ask", "/api/ask/follow-up"]) {
    const response = proxy(
      makeProxyRequest(apiRoute, {
        host: "reader.example.org",
        method: "POST",
      }),
    );
    assert.equal(response.status, 503, apiRoute);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "service_paused");
  }

  // Page routes pass through to render their calm localized paused notice.
  const home = proxy(makeProxyRequest("/", { host: "reader.example.org" }));
  assert.notEqual(home.status, 302);
  assert.notEqual(home.status, 403);

  // Public source routes remain unaffected.
  const source = proxy(
    makeProxyRequest("/source/step/701888", { host: "reader.example.org" }),
  );
  assert.notEqual(source.status, 503);
  assert.notEqual(source.status, 403);
});

test("REDIRECT_TO_ORIGIN redirects retired hosts while keeping Render health checks, operator blocks, and the destination host intact", (t) => {
  const previous = process.env.REDIRECT_TO_ORIGIN;
  t.after(() => {
    if (previous === undefined) delete process.env.REDIRECT_TO_ORIGIN;
    else process.env.REDIRECT_TO_ORIGIN = previous;
  });
  process.env.REDIRECT_TO_ORIGIN = "https://klarantwort.app";

  for (const [path, method, expectedLocation] of [
    ["/", "GET", "https://klarantwort.app/"],
    [
      "/ask?q=grid+charges&l=en",
      "GET",
      "https://klarantwort.app/ask?q=grid+charges&l=en",
    ],
    ["/access", "GET", "https://klarantwort.app/access"],
    ["/access", "HEAD", "https://klarantwort.app/access"],
    [
      "/source/step/701888",
      "GET",
      "https://klarantwort.app/source/step/701888",
    ],
  ] as const) {
    const response = proxy(
      makeProxyRequest(path, { host: "klarantwort.onrender.com", method }),
    );
    assert.equal(response.status, 301, `${method} ${path}`);
    assert.equal(response.headers.get("location"), expectedLocation);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  }

  for (const [apiPath, method] of [
    ["/api/ask", "POST"],
    ["/api/select", "POST"],
    ["/api/access", "POST"],
    ["/api/access", "DELETE"],
  ] as const) {
    const response = proxy(
      makeProxyRequest(apiPath, {
        host: "klarantwort.onrender.com",
        method,
      }),
    );
    assert.equal(response.status, 308, `${method} ${apiPath}`);
    assert.equal(
      response.headers.get("location"),
      `https://klarantwort.app${apiPath}`,
    );
  }

  for (const method of ["GET", "HEAD"] as const) {
    const health = proxy(
      new NextRequest("https://klarantwort.onrender.com/access", {
        method,
        headers: {
          host: "klarantwort.onrender.com",
          "user-agent": "Render/1.0",
          cookie: `${READER_INVITE_COOKIE}=${VALID_TOKEN}`,
        },
      }),
    );
    assert.equal(health.status, 200, `Render ${method} /access`);
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal(health.headers.get("x-robots-tag"), "noindex, nofollow");
  }

  // Render User-Agent on non-/access routes still redirects.
  const renderRoot = proxy(
    new NextRequest("https://klarantwort.onrender.com/", {
      method: "GET",
      headers: {
        host: "klarantwort.onrender.com",
        "user-agent": "Render/1.0",
      },
    }),
  );
  assert.equal(renderRoot.status, 301);
  assert.equal(renderRoot.headers.get("location"), "https://klarantwort.app/");

  const renderApiAccess = proxy(
    new NextRequest("https://klarantwort.onrender.com/api/access", {
      method: "POST",
      headers: {
        host: "klarantwort.onrender.com",
        "user-agent": "Render/1.0",
      },
    }),
  );
  assert.equal(renderApiAccess.status, 308);
  assert.equal(
    renderApiAccess.headers.get("location"),
    "https://klarantwort.app/api/access",
  );

  for (const opPath of ["/admin", "/api/collect"]) {
    const blocked = proxy(
      makeProxyRequest(opPath, { host: "klarantwort.onrender.com" }),
    );
    assert.equal(blocked.status, 403, `GET ${opPath}`);
  }

  // Local operator-only routes are not redirected.
  const localAdmin = proxy(
    makeProxyRequest("/admin", { host: "127.0.0.1:3000" }),
  );
  assert.notEqual(localAdmin.status, 301);
  assert.notEqual(localAdmin.status, 302);
  assert.notEqual(localAdmin.status, 308);
  assert.notEqual(localAdmin.status, 403);

  const badMethod = proxy(
    makeProxyRequest("/", {
      host: "klarantwort.onrender.com",
      method: "POST",
    }),
  );
  assert.equal(badMethod.status, 405);

  // Requests already on the destination origin skip the canonical redirect and
  // run the normal invite gate instead of looping.
  const onTarget = proxy(
    new NextRequest("https://klarantwort.app/", {
      headers: {
        host: "klarantwort.app",
        "x-forwarded-proto": "https",
      },
    }),
  );
  assert.equal(onTarget.status, 302);
  assert.equal(
    onTarget.headers.get("location"),
    "https://klarantwort.app/access",
  );
});

test("READER_ACCESS_MODE=public allows reader routes off loopback while keeping operator blocks, /access, /source/*, and 405 intact", (t) => {
  const previous = process.env.READER_ACCESS_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.READER_ACCESS_MODE;
    else process.env.READER_ACCESS_MODE = previous;
  });
  process.env.READER_ACCESS_MODE = "public";

  for (const [route, method] of [
    ["/", "GET"],
    ["/ask?q=test", "GET"],
    ["/api/select", "POST"],
    ["/api/ask", "POST"],
    ["/api/ask/follow-up", "POST"],
  ] as const) {
    const allowed = proxy(
      makeProxyRequest(route, { host: "reader.example.org", method }),
    );
    assert.notEqual(allowed.status, 302, `${method} ${route}`);
    assert.notEqual(allowed.status, 401, `${method} ${route}`);
    assert.notEqual(allowed.status, 403, `${method} ${route}`);
    assert.notEqual(allowed.status, 503, `${method} ${route}`);
  }

  for (const opRoute of [
    "/admin",
    "/api/collect",
    "/api/drain",
    "/ask/fixtures/supported",
  ]) {
    const blocked = proxy(
      makeProxyRequest(opRoute, { host: "reader.example.org" }),
    );
    assert.equal(blocked.status, 403, `GET ${opRoute}`);
  }

  for (const [route, method] of [
    ["/access", "GET"],
    ["/access", "HEAD"],
    ["/source/step/701888", "GET"],
    ["/source/proceeding/339848", "HEAD"],
    ["/source/document/291709", "GET"],
  ] as const) {
    const open = proxy(
      makeProxyRequest(route, { host: "reader.example.org", method }),
    );
    assert.notEqual(open.status, 302, `${method} ${route}`);
    assert.notEqual(open.status, 401, `${method} ${route}`);
    assert.notEqual(open.status, 403, `${method} ${route}`);
  }

  for (const page of ["/", "/ask"]) {
    const badMethod = proxy(
      makeProxyRequest(page, { host: "reader.example.org", method: "POST" }),
    );
    assert.equal(badMethod.status, 405, `POST ${page}`);
    assert.equal(badMethod.headers.get("allow"), "GET, HEAD");
  }
});

test("proxy adds Turnstile CSP strictly on active public-mode / and /ask pages", (t) => {
  const saved = {
    READER_ACCESS_MODE: process.env.READER_ACCESS_MODE,
    TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    TURNSTILE_EXPECTED_HOSTNAMES: process.env.TURNSTILE_EXPECTED_HOSTNAMES,
    READER_VERIFICATION_SECRET: process.env.READER_VERIFICATION_SECRET,
    READER_BOT_VERIFICATION_BYPASS: process.env.READER_BOT_VERIFICATION_BYPASS,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.READER_ACCESS_MODE = "public";
  process.env.TURNSTILE_SITE_KEY = "0x4AAAAAAAtestsite";
  process.env.TURNSTILE_SECRET_KEY = "0x4AAAAAAAtestsecret";
  process.env.TURNSTILE_EXPECTED_HOSTNAMES = "klarantwort.app";
  process.env.READER_VERIFICATION_SECRET =
    "test-verification-secret-at-least-32-chars";
  delete process.env.READER_BOT_VERIFICATION_BYPASS;

  // Active public mode reader pages allow Turnstile script-src and frame-src only.
  for (const page of ["/", "/ask?q=test"]) {
    const res = proxy(makeProxyRequest(page, { host: "klarantwort.app" }));
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'none'/, page);
    assert.match(csp, /base-uri 'none'/, page);
    assert.match(csp, /frame-ancestors 'none'/, page);
    assert.match(
      csp,
      /script-src[^;]*https:\/\/challenges\.cloudflare\.com/,
      page,
    );
    assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/, page);
  }

  // /source/*, /access, and /api/* NEVER receive Turnstile CSP permissions.
  for (const [route, method] of [
    ["/source/step/701888", "GET"],
    ["/source/proceeding/339848", "GET"],
    ["/source/document/291709", "GET"],
    ["/access", "GET"],
    ["/api/verify-human", "POST"],
    ["/api/select", "POST"],
  ] as const) {
    const res = proxy(
      makeProxyRequest(route, { host: "klarantwort.app", method }),
    );
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'none'/, route);
    assert.doesNotMatch(csp, /challenges\.cloudflare\.com|frame-src/, route);
  }

  // Bypassed, misconfigured, invite, auto, and disabled modes never widen CSP.
  process.env.READER_BOT_VERIFICATION_BYPASS = "1";
  const bypassedCsp =
    proxy(makeProxyRequest("/", { host: "klarantwort.app" })).headers.get(
      "content-security-policy",
    ) ?? "";
  assert.doesNotMatch(bypassedCsp, /challenges\.cloudflare\.com|frame-src/);

  delete process.env.READER_BOT_VERIFICATION_BYPASS;
  for (const mode of ["invite", "auto", "disabled"] as const) {
    process.env.READER_ACCESS_MODE = mode;
    const csp =
      proxy(makeProxyRequest("/", { host: "klarantwort.app" })).headers.get(
        "content-security-policy",
      ) ?? "";
    assert.doesNotMatch(csp, /challenges\.cloudflare\.com|frame-src/, mode);
  }

  process.env.READER_ACCESS_MODE = "public";
  delete process.env.TURNSTILE_SITE_KEY;
  const misconfiguredCsp =
    proxy(makeProxyRequest("/", { host: "klarantwort.app" })).headers.get(
      "content-security-policy",
    ) ?? "";
  assert.doesNotMatch(
    misconfiguredCsp,
    /challenges\.cloudflare\.com|frame-src/,
  );
});
