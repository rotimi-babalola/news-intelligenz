import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server.js";
import { classifyRoute, proxy } from "../proxy.js";
import { mayGenerateAnswer } from "../src/reader/request-gate.js";

const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name] ?? null,
});

function makeProxyRequest(
  path: string,
  { host, method = "GET" }: { host: string; method?: string },
) {
  return new NextRequest(`http://${host}${path}`, {
    method,
    headers: { host },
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

test("cited source routes resolve publicly for GET and HEAD without a local host or admin session", () => {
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
        assert.ok(
          response.headers.get("content-security-policy"),
          `missing CSP on ${route}`,
        );
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
    }
  }
});

test("route classification cleanly separates public sources, reader app, and operator routes", () => {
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

  for (const path of [
    "/",
    "/ask",
    "/ask/fixtures/supported",
    "/api/ask",
    "/api/ask/follow-up",
    "/api/select",
  ]) {
    assert.equal(classifyRoute(path, "GET"), "reader-app", path);
  }

  for (const path of ["/api/collect", "/api/drain", "/admin", "/prototype/x"]) {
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

test("operator and admin routes stay blocked outside localhost", () => {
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
    "/admin",
  ];
  for (const route of operatorRoutes) {
    const response = proxy(
      makeProxyRequest(route, { host: "reader.example.org" }),
    );
    assert.equal(response.status, 403, `GET ${route} should be blocked`);
  }
});

test("model-spending reader routes keep their pre-#134 localhost gate", () => {
  const readerAppRoutes = [
    "/",
    "/ask?q=test",
    "/ask/fixtures/supported",
    "/api/ask",
    "/api/ask/follow-up",
    "/api/select",
  ];
  for (const route of readerAppRoutes) {
    const blocked = proxy(
      makeProxyRequest(route, { host: "reader.example.org" }),
    );
    assert.equal(blocked.status, 403, `${route} on non-local host`);
    const local = proxy(makeProxyRequest(route, { host: "127.0.0.1:3000" }));
    assert.notEqual(local.status, 403, `${route} on 127.0.0.1`);
  }
});
