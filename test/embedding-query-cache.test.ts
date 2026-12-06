import assert from "node:assert/strict";
import { test } from "node:test";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants.js";
import {
  createEmbeddingProvider,
  type EmbeddingConfig,
} from "../src/dip/search/embedding.js";

const testConfig = (): EmbeddingConfig => ({
  model: "query-cache-model",
  indexId: "ollama:query-cache-model:test",
  baseUrl: "http://127.0.0.1:11434",
  apiKey: undefined,
  format: "ollama",
  documentInstruction: "",
  queryInstruction: "",
});

const unitVector = () =>
  Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) =>
    index === 0 ? 1 : 0,
  );

test("a repeated query embedding is not billed again", async () => {
  let calls = 0;
  const provider = createEmbeddingProvider({
    config: testConfig,
    fetch: async () => {
      calls++;
      return new Response(
        JSON.stringify({
          model: "query-cache-model",
          embeddings: [unitVector()],
          usage: { total_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  await provider.embedText("  Wie   hoch ist die Abgabe? ", "query");
  await provider.embedText("wie hoch ist die abgabe?", "query");
  assert.equal(calls, 1, "case and whitespace normalise to one cache entry");

  await provider.embedText("Andere Frage", "query");
  await provider.embedText("Andere Frage", "document");
  assert.equal(calls, 3, "a new query and a document each miss the cache");
  assert.equal(provider.cost().cachedQueries, 1);
  assert.equal(provider.cost().billedTokens, 9);
});

test("concurrent identical query embeddings coalesce into one provider call", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = createEmbeddingProvider({
    config: testConfig,
    fetch: async () => {
      calls++;
      await gate;
      return new Response(
        JSON.stringify({
          model: "query-cache-model",
          embeddings: [unitVector()],
          usage: { total_tokens: 4 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const first = provider.embedText("Stromnetzentgelte", "query");
  const second = provider.embedText("  stromnetzentgelte ", "query");
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(provider.cost().billedTokens, 4);
});
