import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalPageError } from "../src/dip/collection/pages.js";
import { liveVorgangFetcher } from "../src/dip/collection/proceedings.js";
import { liveStepsFetcher } from "../src/dip/collection/steps.js";
import { RateLimitedError } from "../src/jobs/index.js";

function stubFetch(
  t: { after: (fn: () => void) => void },
  handler: typeof globalThis.fetch,
) {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = handler;
}

test("DIP /vorgang 403 surfaces JSON error detail and throws TerminalPageError", async (t) => {
  stubFetch(t, async () =>
    Response.json({ code: 403, message: "Invalid API key" }, { status: 403 }),
  );

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof TerminalPageError &&
      error.message ===
        "DIP /vorgang [term=21] failed: HTTP 403 (Invalid API key)",
  );
});

test("DIP error details redact echoed ApiKey tokens and raw API keys", async (t) => {
  stubFetch(t, async () =>
    Response.json(
      {
        message:
          "Rejected ApiKey secret-dip-token and raw=secret-dip-token for endpoint",
      },
      { status: 401 },
    ),
  );

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof TerminalPageError &&
      !error.message.includes("secret-dip-token") &&
      error.message ===
        "DIP /vorgang [term=21] failed: HTTP 401 (Rejected ApiKey <redacted> and raw=<redacted> for endpoint)",
  );
});

test("DIP /vorgangsposition 429 keeps Retry-After and includes context and detail", async (t) => {
  stubFetch(t, async () =>
    Response.json(
      { message: "Too many requests" },
      { status: 429, headers: { "retry-after": "4" } },
    ),
  );

  const { fetchPage } = liveStepsFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21, vorgangIds: ["1", "2"] }),
    (error: unknown) =>
      error instanceof RateLimitedError &&
      error.retryAfterMs === 4_000 &&
      error.message ===
        "DIP /vorgangsposition [term=21 vorgangIds=2] failed: HTTP 429 (Too many requests)",
  );
});

test("DIP /vorgang/:id returns null on 404 and encodes the id", async (t) => {
  let requestedUrl = "";
  stubFetch(t, async (input) => {
    requestedUrl = String(input);
    return new Response("", { status: 404 });
  });

  const { fetchVorgang } = liveStepsFetcher("secret-dip-token");
  assert.equal(await fetchVorgang("339567/a"), null);
  assert.equal(
    requestedUrl,
    "https://search.dip.bundestag.de/api/v1/vorgang/339567%2Fa?format=json",
  );
});

test("DIP /vorgang/:id skips HTML error bodies on 502", async (t) => {
  stubFetch(
    t,
    async () =>
      new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
  );

  const { fetchVorgang } = liveStepsFetcher("secret-dip-token");
  await assert.rejects(
    fetchVorgang("339567"),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof TerminalPageError) &&
      error.message === "DIP /vorgang/339567 failed: HTTP 502",
  );
});

test("DIP non-JSON 200 response includes context and preserves cause", async (t) => {
  stubFetch(
    t,
    async () =>
      new Response("not-json", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  );

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21, cursor: "abc" }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "DIP /vorgang [term=21 paginated] returned non-JSON response" &&
      error.cause instanceof SyntaxError,
  );
});

test("DIP null HTTP 200 payload throws contextual unexpected payload error", async (t) => {
  stubFetch(t, async () => Response.json(null, { status: 200 }));

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "DIP /vorgang [term=21] returned an unexpected payload",
  );
});

test("DIP timeout attaches AbortSignal and reports duration", async (t) => {
  let observedSignal: AbortSignal | null | undefined;
  stubFetch(t, async (_url, init) => {
    observedSignal = init?.signal;
    throw new DOMException("aborted", "TimeoutError");
  });

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "DIP /vorgang [term=21] request failed: timed out after 30000ms" &&
      error.cause instanceof DOMException &&
      error.cause.name === "TimeoutError",
  );
  assert.ok(observedSignal instanceof AbortSignal);
});

test("DIP network error surfaces nested cause and preserves original cause", async (t) => {
  const nested = Object.assign(
    new Error("connect ECONNREFUSED 127.0.0.1:443"),
    {
      code: "ECONNREFUSED",
    },
  );
  stubFetch(t, async () => {
    throw new TypeError("fetch failed", { cause: nested });
  });

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "DIP /vorgang [term=21] request failed: fetch failed: connect ECONNREFUSED 127.0.0.1:443" &&
      error.cause instanceof TypeError,
  );
});
