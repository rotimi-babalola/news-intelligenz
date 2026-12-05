import assert from "node:assert/strict";
import { test } from "node:test";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants.js";
import { embedText, embeddingCost } from "../src/dip/search/embedding.js";

const ENV_KEYS = [
  "EMBEDDING_API_FORMAT",
  "EMBEDDING_MODEL",
  "EMBEDDING_INDEX_ID",
  "EMBEDDING_BASE_URL",
  "EMBEDDING_API_KEY",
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
  process.env.EMBEDDING_API_FORMAT = "ollama";
  process.env.EMBEDDING_MODEL = "query-cache-model";
  process.env.EMBEDDING_INDEX_ID = "query-cache-test";
}

test("a repeated query embedding is not billed again", async (t) => {
  configure(t);
  const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) =>
    index === 0 ? 1 : 0,
  );
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({
        model: "query-cache-model",
        embeddings: [vector],
        usage: { total_tokens: 3 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const costBefore = embeddingCost();

  await embedText("  Wie   hoch ist die Abgabe? ", "query");
  await embedText("wie hoch ist die abgabe?", "query");
  assert.equal(calls, 1, "case and whitespace normalise to one cache entry");

  await embedText("Andere Frage", "query");
  await embedText("Andere Frage", "document");
  assert.equal(calls, 3, "a new query and a document each miss the cache");
  assert.ok(embeddingCost().cachedQueries > costBefore.cachedQueries);
});
