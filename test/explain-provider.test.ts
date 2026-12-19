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
