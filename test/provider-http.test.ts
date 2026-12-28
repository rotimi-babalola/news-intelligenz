import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimitedError } from "../src/jobs/index.js";
import { fetchProviderJson } from "../src/provider-http.js";

test("fetchProviderJson caps error body reads at 16 KiB and cancels the stream", async () => {
  let pulls = 0;
  let canceled = false;
  const chunk = new Uint8Array(8_192).fill(0x61); // "a"
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls > 100) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      canceled = true;
    },
  });

  await assert.rejects(
    fetchProviderJson("https://example.com/api", {
      label: "Test provider",
      fetchFn: async () =>
        new Response(stream, {
          status: 500,
          headers: { "content-type": "text/plain" },
        }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.startsWith("Test provider failed: HTTP 500 (") &&
      error.message.endsWith("…)"),
  );

  assert.equal(canceled, true);
  assert.ok(
    pulls <= 3,
    `expected stream to stop after <=3 pulls, got ${pulls}`,
  );
});

test("fetchProviderJson cancels text/html error bodies and skips angle-bracket text/plain", async () => {
  let canceled = false;
  const htmlStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("<html>502</html>"));
    },
    cancel() {
      canceled = true;
    },
  });

  await assert.rejects(
    fetchProviderJson("https://example.com/html", {
      label: "Test provider",
      fetchFn: async () =>
        new Response(htmlStream, {
          status: 502,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider failed: HTTP 502",
  );
  assert.equal(canceled, true);

  await assert.rejects(
    fetchProviderJson("https://example.com/xml", {
      label: "Test provider",
      fetchFn: async () =>
        new Response("<error>gateway</error>", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider failed: HTTP 502",
  );
});

test("fetchProviderJson handles JSON null, string errors, and error.type fallback", async () => {
  await assert.rejects(
    fetchProviderJson("https://example.com/null", {
      label: "Test provider",
      fetchFn: async () => Response.json(null, { status: 500 }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider failed: HTTP 500",
  );

  await assert.rejects(
    fetchProviderJson("https://example.com/string", {
      label: "Test provider",
      fetchFn: async () => Response.json("Unauthorized", { status: 401 }),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider failed: HTTP 401 (Unauthorized)",
  );

  await assert.rejects(
    fetchProviderJson("https://example.com/type", {
      label: "Test provider",
      fetchFn: async () =>
        Response.json(
          { error: { type: "server_error", message: "Backend failed" } },
          { status: 500 },
        ),
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Test provider failed: HTTP 500 (server_error: Backend failed)",
  );
});

test("fetchProviderJson redacts exact secrets, Voyage keys, Bearer/ApiKey/sk- keys, and ANSI control chars", async () => {
  const customSecret = "opaque_secret_value_99";
  const voyageKey = "pa-1234567890abcdef123456";
  await assert.rejects(
    fetchProviderJson("https://example.com/redact", {
      label: "Test provider",
      secrets: [customSecret, "abc"], // short secret (< 6 chars) must not corrupt prose
      fetchFn: async () =>
        Response.json(
          {
            error: {
              message: `\u001b[31mDenied\u001b[0m key=${customSecret} voyage=${voyageKey} Bearer tok_123 ApiKey dip_456 sk-proj-789 abc-word\u0007`,
            },
          },
          { status: 401 },
        ),
    }),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes(customSecret) &&
      !error.message.includes(voyageKey) &&
      !error.message.includes("tok_123") &&
      !error.message.includes("dip_456") &&
      !error.message.includes("sk-proj-789") &&
      !error.message.includes("\u001b") &&
      !error.message.includes("\u0007") &&
      error.message ===
        "Test provider failed: HTTP 401 (Denied key=<redacted> voyage=<redacted> Bearer <redacted> ApiKey <redacted> <redacted> abc-word)",
  );
});

test("fetchProviderJson distinguishes TimeoutError, AbortError, nested cause, and redacts network errors", async () => {
  await assert.rejects(
    fetchProviderJson("https://example.com/timeout-no-ms", {
      label: "Test provider",
      fetchFn: async () => {
        throw new DOMException("aborted", "TimeoutError");
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider request failed: request timed out",
  );

  await assert.rejects(
    fetchProviderJson("https://example.com/timeout-ms", {
      label: "Test provider",
      timeoutMs: 5_000,
      fetchFn: async () => {
        throw new DOMException("aborted", "TimeoutError");
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider request failed: timed out after 5000ms",
  );

  await assert.rejects(
    fetchProviderJson("https://example.com/abort", {
      label: "Test provider",
      timeoutMs: 5_000,
      fetchFn: async () => {
        throw new DOMException("aborted", "AbortError");
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Test provider request failed: request aborted",
  );

  const nested = Object.assign(
    new Error("connect ECONNREFUSED 127.0.0.1:11434"),
    {
      code: "ECONNREFUSED",
    },
  );
  await assert.rejects(
    fetchProviderJson("https://example.com/nested", {
      label: "Test provider",
      fetchFn: async () => {
        throw new TypeError("fetch failed", { cause: nested });
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Test provider request failed: fetch failed: connect ECONNREFUSED 127.0.0.1:11434" &&
      error.cause instanceof TypeError,
  );

  const rawSecret = "my_raw_network_secret";
  await assert.rejects(
    fetchProviderJson("https://example.com/net-secret", {
      label: "Test provider",
      secrets: [rawSecret],
      fetchFn: async () => {
        throw new Error(`Proxy rejected ${rawSecret}`);
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes(rawSecret) &&
      error.message ===
        "Test provider request failed: Proxy rejected <redacted>",
  );
});

test("fetchProviderJson cancels 404 bodies when allowNotFound is true", async () => {
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("not found"));
    },
    cancel() {
      canceled = true;
    },
  });

  const result = await fetchProviderJson("https://example.com/missing", {
    label: "Test provider",
    allowNotFound: true,
    fetchFn: async () => new Response(stream, { status: 404 }),
  });
  assert.equal(result, null);
  assert.equal(canceled, true);
});

test("fetchProviderJson throws RateLimitedError with Retry-After or 60s default and combines signals", async () => {
  await assert.rejects(
    fetchProviderJson("https://example.com/429-header", {
      label: "Test provider",
      fetchFn: async () =>
        new Response("", { status: 429, headers: { "retry-after": "7" } }),
    }),
    (error: unknown) =>
      error instanceof RateLimitedError &&
      error.retryAfterMs === 7_000 &&
      error.message === "Test provider failed: HTTP 429",
  );

  await assert.rejects(
    fetchProviderJson("https://example.com/429-default", {
      label: "Test provider",
      fetchFn: async () => new Response("", { status: 429 }),
    }),
    (error: unknown) =>
      error instanceof RateLimitedError &&
      error.retryAfterMs === 60_000 &&
      error.message === "Test provider failed: HTTP 429",
  );

  const callerController = new AbortController();
  let observedSignal: AbortSignal | null | undefined;
  const payload = await fetchProviderJson("https://example.com/signal", {
    label: "Test provider",
    init: { signal: callerController.signal },
    timeoutMs: 10_000,
    fetchFn: async (_url, init) => {
      observedSignal = init?.signal;
      return Response.json({ ok: true });
    },
  });
  assert.deepEqual(payload, { ok: true });
  assert.ok(observedSignal instanceof AbortSignal);
  assert.notEqual(observedSignal, callerController.signal);
  callerController.abort();
  assert.equal(observedSignal.aborted, true);
});
