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
        "DIP /vorgang [term=21] responded 403 (Invalid API key)",
  );
});

test("DIP error details redact echoed ApiKey tokens", async (t) => {
  stubFetch(t, async () =>
    Response.json(
      { message: "Rejected ApiKey secret-dip-token for endpoint" },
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
        "DIP /vorgang [term=21] responded 401 (Rejected ApiKey <redacted> for endpoint)",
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
        "DIP /vorgangsposition [term=21 vorgangIds=2] responded 429 (Too many requests)",
  );
});

test("DIP /vorgang/:id returns null on 404 and skips HTML on 502", async (t) => {
  const { fetchVorgang } = liveStepsFetcher("secret-dip-token");

  stubFetch(t, async () => new Response("", { status: 404 }));
  assert.equal(await fetchVorgang("339567"), null);

  stubFetch(
    t,
    async () =>
      new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
  );
  await assert.rejects(
    fetchVorgang("339567"),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof TerminalPageError) &&
      error.message === "DIP /vorgang/339567 responded 502",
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

test("DIP network error includes context and preserves cause", async (t) => {
  stubFetch(t, async () => {
    throw new TypeError("fetch failed");
  });

  const fetchPage = liveVorgangFetcher("secret-dip-token");
  await assert.rejects(
    fetchPage({ wahlperiode: 21 }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "DIP /vorgang [term=21] request failed: fetch failed" &&
      error.cause instanceof TypeError,
  );
});
