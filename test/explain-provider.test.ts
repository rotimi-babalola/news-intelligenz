import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimitedError } from "../src/jobs/index.js";
import {
  chatCompletionsProvider,
  explainUsage,
} from "../src/dip/explain/provider.js";

const ENV_KEYS = [
  "EXPLAIN_MODEL",
  "EXPLAIN_FAST_MODEL",
  "EXPLAIN_BASE_URL",
  "EXPLAIN_API_KEY",
] as const;

function configure(t: { after: (fn: () => void) => void }) {
  const previous = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.EXPLAIN_MODEL = "main-model";
  process.env.EXPLAIN_FAST_MODEL = "fast-model";
  process.env.EXPLAIN_BASE_URL = "http://127.0.0.1:1";
  process.env.EXPLAIN_API_KEY = "test-key";
}

test("auxiliary calls use the fast model and every call is metered", async (t) => {
  configure(t);
  const models: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "{}" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const provider = chatCompletionsProvider();
  const before = explainUsage();
  await provider.generate({ question: "q", language: "en", evidence: [] });
  await provider.translate({ language: "en", pages: [] });
  const after = explainUsage();

  assert.deepEqual(models, ["main-model", "fast-model"]);
  assert.equal(after.calls - before.calls, 2);
  assert.equal(after.promptTokens - before.promptTokens, 20);
  assert.equal(after.completionTokens - before.completionTokens, 10);
  assert.deepEqual(provider.usage?.(), {
    calls: 2,
    promptTokens: 20,
    completionTokens: 10,
    unmeteredCalls: 0,
  });
});

test("a provider 429 carries Retry-After instead of a generic failure", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    new Response("", { status: 429, headers: { "retry-after": "2" } });
  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.verify({ language: "en", evidence: [], claims: [] }),
    (error) =>
      error instanceof RateLimitedError && error.retryAfterMs === 2_000,
  );
});

test("proceedings summary uses fast model, falls back to main model, and tracks identity", async (t) => {
  configure(t);
  const models: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    signals.push(init?.signal);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"lead":"ok","items":[]}' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const withFast = chatCompletionsProvider();
  assert.ok(withFast.summarizeProceedings);
  assert.ok(withFast.proceedingsSummaryIdentity);
  await withFast.summarizeProceedings({
    question: "housing costs",
    language: "en",
    proceedings: [],
  });

  delete process.env.EXPLAIN_FAST_MODEL;
  const fallbackMain = chatCompletionsProvider();
  assert.ok(fallbackMain.summarizeProceedings);
  assert.notEqual(
    fallbackMain.proceedingsSummaryIdentity,
    withFast.proceedingsSummaryIdentity,
  );
  await fallbackMain.summarizeProceedings({
    question: "housing costs",
    language: "de",
    proceedings: [],
  });

  assert.deepEqual(models, ["fast-model", "main-model"]);
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  assert.equal(withFast.usage?.().calls, 1);
  assert.equal(fallbackMain.usage?.().calls, 1);
});

test("answer summary uses fast model, falls back to main model, and tracks identity", async (t) => {
  configure(t);
  const models: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    signals.push(init?.signal);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '{"lead":{"text":"ok","claimIds":["c1"]},"points":[{"text":"detail","claimIds":["c1"]}]}',
            },
          },
        ],
        usage: { prompt_tokens: 14, completion_tokens: 9 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const withFast = chatCompletionsProvider();
  assert.ok(withFast.summarizeAnswer);
  assert.ok(withFast.answerSummaryIdentity);
  assert.notEqual(
    withFast.answerSummaryIdentity,
    withFast.proceedingsSummaryIdentity,
  );
  await withFast.summarizeAnswer({
    question: "housing costs",
    language: "en",
    sections: [],
  });

  delete process.env.EXPLAIN_FAST_MODEL;
  const fallbackMain = chatCompletionsProvider();
  assert.ok(fallbackMain.summarizeAnswer);
  assert.notEqual(
    fallbackMain.answerSummaryIdentity,
    withFast.answerSummaryIdentity,
  );
  await fallbackMain.summarizeAnswer({
    question: "housing costs",
    language: "de",
    sections: [],
  });

  assert.deepEqual(models, ["fast-model", "main-model"]);
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  assert.equal(withFast.usage?.().calls, 1);
  assert.equal(fallbackMain.usage?.().calls, 1);
});

test("simple summary uses fast model, falls back to main model, and tracks distinct identity", async (t) => {
  configure(t);
  const models: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    signals.push(init?.signal);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '{"lead":{"text":"ok","claimIds":["c1"]},"points":[{"text":"detail","claimIds":["c1"]}]}',
            },
          },
        ],
        usage: { prompt_tokens: 15, completion_tokens: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const withFast = chatCompletionsProvider();
  assert.ok(withFast.summarizeSimple);
  assert.ok(withFast.simpleSummaryIdentity);
  assert.notEqual(
    withFast.simpleSummaryIdentity,
    withFast.answerSummaryIdentity,
  );
  assert.notEqual(
    withFast.simpleSummaryIdentity,
    withFast.proceedingsSummaryIdentity,
  );
  await withFast.summarizeSimple({
    question: "housing costs",
    language: "en",
    proceedings: [],
    sections: [],
  });

  delete process.env.EXPLAIN_FAST_MODEL;
  const fallbackMain = chatCompletionsProvider();
  assert.ok(fallbackMain.summarizeSimple);
  assert.notEqual(
    fallbackMain.simpleSummaryIdentity,
    withFast.simpleSummaryIdentity,
  );
  await fallbackMain.summarizeSimple({
    question: "housing costs",
    language: "de",
    proceedings: [],
    sections: [],
  });

  assert.deepEqual(models, ["fast-model", "main-model"]);
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  assert.equal(withFast.usage?.().calls, 1);
  assert.equal(fallbackMain.usage?.().calls, 1);
});

test("explainer HTTP errors include operation, model, host, and redacted provider detail", async (t) => {
  configure(t);
  process.env.EXPLAIN_MODEL = "text-embeddding-3-small";
  globalThis.fetch = async () =>
    Response.json(
      {
        error: {
          code: "model_not_found",
          message:
            "The model `text-embeddding-3-small` does not exist or you do not have access to it.",
        },
      },
      { status: 403 },
    );

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.generate({ question: "q", language: "en", evidence: [] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [generate model=text-embeddding-3-small host=127.0.0.1:1] failed: HTTP 403 (model_not_found: The model `text-embeddding-3-small` does not exist or you do not have access to it.)",
  );
});

test("explainer HTTP errors redact API keys and Bearer tokens", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    Response.json(
      {
        error: {
          code: "invalid_api_key",
          message:
            "Incorrect API key sk-proj-secret123456 with header Bearer tok_abc987",
        },
      },
      { status: 401 },
    );

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.verify({ language: "en", evidence: [], claims: [] }),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes("sk-proj-secret123456") &&
      !error.message.includes("tok_abc987") &&
      error.message.includes(
        "[verify model=main-model host=127.0.0.1:1] failed: HTTP 401 (invalid_api_key: Incorrect API key <redacted> with header Bearer <redacted>)",
      ),
  );
});

test("explainer HTTP errors redact exact configured API keys without a known prefix", async (t) => {
  configure(t);
  process.env.EXPLAIN_API_KEY = "custom_explain_secret_key";
  globalThis.fetch = async () =>
    Response.json(
      {
        error: {
          code: "invalid_api_key",
          message: "Rejected key custom_explain_secret_key",
        },
      },
      { status: 401 },
    );

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.verify({ language: "en", evidence: [], claims: [] }),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes("custom_explain_secret_key") &&
      error.message ===
        "Explainer provider [verify model=main-model host=127.0.0.1:1] failed: HTTP 401 (invalid_api_key: Rejected key <redacted>)",
  );
});

test("explainer HTML error pages omit HTML bodies", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    new Response("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", {
      status: 502,
      headers: { "content-type": "text/html" },
    });

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.verify({ language: "en", evidence: [], claims: [] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [verify model=main-model host=127.0.0.1:1] failed: HTTP 502",
  );
});

test("explainer 429 with JSON body keeps Retry-After and includes context and detail", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    Response.json(
      {
        error: {
          code: "rate_limit_exceeded",
          message: "Rate limit reached for requests",
        },
      },
      { status: 429, headers: { "retry-after": "3" } },
    );

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.generate({ question: "q", language: "en", evidence: [] }),
    (error: unknown) =>
      error instanceof RateLimitedError &&
      error.retryAfterMs === 3_000 &&
      error.message ===
        "Explainer provider [generate model=main-model host=127.0.0.1:1] failed: HTTP 429 (rate_limit_exceeded: Rate limit reached for requests)",
  );
});

test("explainer null HTTP 200 JSON response reports no answer with context", async (t) => {
  configure(t);
  globalThis.fetch = async () => Response.json(null, { status: 200 });

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.generate({ question: "q", language: "en", evidence: [] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [generate model=main-model host=127.0.0.1:1] returned no answer",
  );
});

test("explainer empty content includes context and finish_reason", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    Response.json({
      choices: [{ message: { content: "" }, finish_reason: "length" }],
      usage: { prompt_tokens: 10, completion_tokens: 0 },
    });

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.translate({ language: "en", pages: [] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [translate model=fast-model host=127.0.0.1:1] returned no answer (finish_reason=length)",
  );
});

test("explainer malformed JSON content includes context and preserves cause", async (t) => {
  configure(t);
  globalThis.fetch = async () =>
    Response.json({
      choices: [{ message: { content: "{not json" } }],
      usage: { prompt_tokens: 5, completion_tokens: 5 },
    });

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.generate({ question: "q", language: "en", evidence: [] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [generate model=main-model host=127.0.0.1:1] returned invalid JSON" &&
      error.cause instanceof SyntaxError,
  );
});

test("explainer fetch timeout includes context, duration, and preserves cause", async (t) => {
  configure(t);
  globalThis.fetch = async () => {
    throw new DOMException("aborted", "TimeoutError");
  };

  const provider = chatCompletionsProvider();
  await assert.rejects(
    provider.summarizeProceedings!({
      question: "housing costs",
      language: "en",
      proceedings: [],
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message ===
        "Explainer provider [summarizeProceedings model=fast-model host=127.0.0.1:1] request failed: timed out after 15000ms" &&
      error.cause instanceof DOMException &&
      error.cause.name === "TimeoutError",
  );
});
