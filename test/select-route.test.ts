import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../app/api/select/route.js";
import { streamedRequest, withEnv } from "./reader-test-helpers.js";

const request = (
  origin: string,
  body: unknown = {},
  contentType = "application/json",
) =>
  new Request("http://localhost:3000/api/select", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin,
      "content-type": contentType,
    },
    body: JSON.stringify(body),
  });

const code = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

test("select rejects foreign origins and non-JSON requests before searching", async () => {
  const foreign = await POST(
    request("https://example.org", { question: "Housing costs?" }),
  );
  assert.equal(foreign.status, 403);
  assert.equal(await code(foreign), "forbidden");

  const wrongType = await POST(
    request("http://localhost:3000", { question: "Housing?" }, "text/plain"),
  );
  assert.equal(wrongType.status, 403);
  assert.equal(await code(wrongType), "forbidden");
});

test("select accepts reverse-proxied HTTPS same-origin requests past CSRF", async () => {
  const proxied = new Request("http://0.0.0.0:10000/api/select", {
    method: "POST",
    headers: {
      host: "0.0.0.0:10000",
      "x-forwarded-host": "klarantwort.onrender.com",
      "x-forwarded-proto": "https",
      origin: "https://klarantwort.onrender.com",
      "content-type": "application/json",
    },
    body: JSON.stringify({ question: "Housing costs?" }),
  });
  const response = await POST(proxied);
  assert.equal(response.status, 401);
  assert.equal(await code(response), "unauthorized");
});

test("select rejects a question over 1,000 characters", async () => {
  const response = await POST(
    request("http://localhost:3000", { question: "a".repeat(1001) }),
  );
  assert.equal(response.status, 400);
  assert.equal(await code(response), "invalid_request");
});

test("select returns a typed search failure when the database is unconfigured", async (t) => {
  const previousUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  delete process.env.DATABASE_URL;

  const response = await POST(
    request("http://localhost:3000", { question: "Housing costs?" }),
  );
  assert.equal(response.status, 500);
  assert.equal(await code(response), "search_failed");
});

test("select rejects payloads over 16 KB with 413 before database work", async (t) => {
  withEnv(t, { DATABASE_URL: undefined });

  const declaredLarge = await POST(
    new Request("http://localhost:3000/api/select", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        "content-length": "20000",
      },
      body: JSON.stringify({ question: "Housing?" }),
    }),
  );
  assert.equal(declaredLarge.status, 413);
  assert.deepEqual(await declaredLarge.json(), {
    error: { code: "invalid_request", message: "Request body is too large." },
  });

  const streamedLarge = await POST(
    streamedRequest(
      "http://localhost:3000/api/select",
      JSON.stringify({ question: "x".repeat(17_000) }),
      {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
    ),
  );
  assert.equal(streamedLarge.status, 413);
  assert.equal(await code(streamedLarge), "invalid_request");
});

test("select returns 503 service_paused before body parsing or DB work when disabled", async (t) => {
  withEnv(t, { READER_ACCESS_MODE: "disabled", DATABASE_URL: undefined });

  const response = await POST(
    request("http://localhost:3000", { question: "x".repeat(20_000) }),
  );
  assert.equal(response.status, 503);
  assert.equal(await code(response), "service_paused");
});
