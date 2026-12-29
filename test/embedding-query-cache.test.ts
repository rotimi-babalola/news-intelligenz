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

test("L2 store hit skips beforeSpend and fetch and warms L1", async () => {
  const persisted = unitVector();
  let fetchCalls = 0;
  let beforeSpendCalls = 0;
  let loadCalls = 0;
  let saveCalls = 0;
  const provider = createEmbeddingProvider({
    config: testConfig,
    fetch: async () => {
      fetchCalls++;
      throw new Error("should not call fetch on L2 cache hit");
    },
  });

  const store = {
    load: async () => {
      loadCalls++;
      return persisted;
    },
    save: async () => {
      saveCalls++;
    },
  };

  const first = await provider.embedText("Wohnkosten senken?", "query", {
    beforeSpend: async () => {
      beforeSpendCalls++;
    },
    store,
  });
  const second = await provider.embedText("  wohnkosten   senken? ", "query", {
    beforeSpend: async () => {
      beforeSpendCalls++;
    },
    store,
  });

  assert.deepEqual(first, persisted);
  assert.deepEqual(second, persisted);
  assert.equal(fetchCalls, 0);
  assert.equal(beforeSpendCalls, 0);
  assert.equal(saveCalls, 0);
  assert.equal(loadCalls, 1, "L2 hit should warm L1 for subsequent calls");
  assert.equal(provider.cost().cachedQueries, 2);
});

test("L2 store persists hashed key without raw query text and degrades gracefully on store errors", async () => {
  const saved: { key: string; embedding: number[] }[] = [];
  let fetchCalls = 0;
  const provider = createEmbeddingProvider({
    config: testConfig,
    fetch: async () => {
      fetchCalls++;
      return new Response(
        JSON.stringify({
          model: "query-cache-model",
          embeddings: [unitVector()],
          usage: { total_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const rawQuery = "Wie entwickeln sich die Stromnetzentgelte 2029?";
  const vector = await provider.embedText(rawQuery, "query", {
    store: {
      load: async () => null,
      save: async (key, embedding) => {
        saved.push({ key, embedding });
      },
    },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(saved.length, 1);
  assert.match(saved[0]!.key, /^[0-9a-f]{64}$/);
  assert.equal(saved[0]!.key.includes("stromnetzentgelte"), false);
  assert.deepEqual(saved[0]!.embedding, vector);

  // Store load/save errors must not break embedText.
  const previousError = console.error;
  console.error = () => {};
  try {
    const recovered = await provider.embedText("Unbekannte Frage", "query", {
      store: {
        load: async () => {
          throw new Error("store read down");
        },
        save: async () => {
          throw new Error("store write down");
        },
      },
    });
    assert.deepEqual(recovered, unitVector());
    assert.equal(fetchCalls, 2);
  } finally {
    console.error = previousError;
  }
});

test("L2 cache key isolates queryInstruction changes even when indexId is fixed", async () => {
  const entries = new Map<string, number[]>();
  const otherVector = Array.from(
    { length: EMBEDDING_DIMENSIONS },
    (_, index) => (index === 1 ? 1 : 0),
  );
  let instruction = "instruction-a";
  let fetchCalls = 0;

  const provider = createEmbeddingProvider({
    config: () => ({
      ...testConfig(),
      indexId: "pinned-index-id",
      queryInstruction: instruction,
    }),
    fetch: async () => {
      fetchCalls++;
      return new Response(
        JSON.stringify({
          model: "query-cache-model",
          embeddings: [fetchCalls === 1 ? unitVector() : otherVector],
          usage: { total_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const store = {
    load: async (key: string) => entries.get(key) ?? null,
    save: async (key: string, embedding: number[]) => {
      entries.set(key, embedding);
    },
  };

  const first = await provider.embedText("Wärmeplanung", "query", { store });
  instruction = "instruction-b";
  const second = await provider.embedText("Wärmeplanung", "query", { store });

  assert.equal(fetchCalls, 2);
  assert.equal(entries.size, 2);
  assert.deepEqual(first, unitVector());
  assert.deepEqual(second, otherVector);
});
