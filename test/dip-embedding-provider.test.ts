import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EmbeddingRequestError,
  createEmbeddingProvider,
  embedText,
  embeddingConfig,
  embeddingInput,
} from "../src/dip/search/embedding.js";
import { RateLimitedError } from "../src/jobs/index.js";

test("OpenAI-compatible provider uses configured model and 1024 dimensions", async () => {
  const previous = { ...process.env };
  try {
    process.env.EMBEDDING_BASE_URL = "https://example.com/v1";
    process.env.EMBEDDING_MODEL = "candidate-a";
    process.env.EMBEDDING_API_KEY = "test-key";
    process.env.EMBEDDING_API_FORMAT = "openai";

    const okProvider = createEmbeddingProvider({
      fetch: async (input, init) => {
        assert.equal(String(input), "https://example.com/v1/embeddings");
        assert.equal(
          (init?.headers as Record<string, string>).Authorization,
          "Bearer test-key",
        );
        assert.deepEqual(JSON.parse(String(init?.body)), {
          model: "candidate-a",
          input: "Hallo Bundestag",
          dimensions: 1024,
          encoding_format: "float",
        });
        return Response.json({
          model: "candidate-a",
          data: [{ embedding: Array(1024).fill(0.1) }],
          usage: { total_tokens: 3 },
        });
      },
    });
    assert.match(
      embeddingConfig().indexId,
      /^openai:candidate-a:[a-f0-9]{12}$/,
    );
    assert.equal((await okProvider.embedText("Hallo Bundestag")).length, 1024);

    const rateLimitedProvider = createEmbeddingProvider({
      fetch: async () =>
        new Response("", { status: 429, headers: { "Retry-After": "2" } }),
    });
    await assert.rejects(
      rateLimitedProvider.embedText("Hallo"),
      (error) =>
        error instanceof RateLimitedError && error.retryAfterMs === 2000,
    );
  } finally {
    process.env = previous;
  }
});

test("default OpenAI settings and provider changes select separate indexes", () => {
  const previous = { ...process.env };
  try {
    delete process.env.EMBEDDING_API_FORMAT;
    delete process.env.EMBEDDING_MODEL;
    delete process.env.EMBEDDING_BASE_URL;
    delete process.env.EMBEDDING_API_KEY;
    delete process.env.EMBEDDING_INDEX_ID;
    delete process.env.EMBEDDING_QUERY_INSTRUCTION;
    delete process.env.EMBEDDING_DOCUMENT_INSTRUCTION;
    process.env.OPENAI_API_KEY = "openai-test-key";
    const selected = embeddingConfig();
    assert.equal(selected.format, "openai");
    assert.equal(selected.model, "text-embedding-3-small");
    assert.equal(selected.baseUrl, "https://api.openai.com/v1");
    assert.equal(selected.apiKey, "openai-test-key");
    assert.equal(selected.queryInstruction, "");
    process.env.OPENAI_API_KEY = "rotated-key";
    assert.equal(embeddingConfig().indexId, selected.indexId);
    process.env.EMBEDDING_BASE_URL = "https://api.openai.com/v1/";
    assert.equal(embeddingConfig().indexId, selected.indexId);
    delete process.env.EMBEDDING_BASE_URL;
    process.env.EMBEDDING_MODEL = "text-embedding-3-large";
    assert.notEqual(embeddingConfig().indexId, selected.indexId);
    process.env.EMBEDDING_MODEL = selected.model;
    process.env.EMBEDDING_QUERY_INSTRUCTION = "Find parliamentary evidence";
    assert.notEqual(embeddingConfig().indexId, selected.indexId);
    delete process.env.EMBEDDING_QUERY_INSTRUCTION;
    process.env.EMBEDDING_API_FORMAT = "ollama";
    process.env.EMBEDDING_MODEL = "qwen3-embedding:0.6b";
    assert.equal(embeddingConfig().baseUrl, "http://127.0.0.1:11434");
    assert.match(embeddingInput("Frage", "query"), /^Instruct: /);
    assert.notEqual(embeddingConfig().indexId, selected.indexId);
    process.env.EMBEDDING_API_FORMAT = "voyage";
    assert.throws(() => embeddingConfig(), /EMBEDDING_BASE_URL/);
  } finally {
    process.env = previous;
  }
});

test("default OpenAI endpoint requires a key before requesting an embedding", async () => {
  const previous = { ...process.env };
  try {
    delete process.env.EMBEDDING_API_FORMAT;
    delete process.env.EMBEDDING_BASE_URL;
    delete process.env.EMBEDDING_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const provider = createEmbeddingProvider({
      fetch: async () => {
        throw new Error("Unexpected request");
      },
    });
    await assert.rejects(
      provider.embedText("test"),
      /OPENAI_API_KEY or EMBEDDING_API_KEY/,
    );
  } finally {
    process.env = previous;
  }
});

test("invalid OLLAMA_PORT fails at request time rather than config load", async () => {
  const previous = { ...process.env };
  try {
    process.env.EMBEDDING_API_FORMAT = "ollama";
    delete process.env.EMBEDDING_BASE_URL;
    process.env.OLLAMA_PORT = "0";
    assert.equal(embeddingConfig().format, "ollama");
    const provider = createEmbeddingProvider({
      fetch: async () => {
        throw new Error("Unexpected request");
      },
    });
    await assert.rejects(
      provider.embedText("test"),
      /OLLAMA_PORT must be a valid TCP port/,
    );
  } finally {
    process.env = previous;
  }
});

test("Voyage requests distinct query and document embeddings", async () => {
  const previous = { ...process.env };
  try {
    process.env.EMBEDDING_BASE_URL = "https://example.com/v1";
    process.env.EMBEDDING_MODEL = "voyage-4";
    process.env.EMBEDDING_API_FORMAT = "voyage";
    const inputTypes: string[] = [];
    const provider = createEmbeddingProvider({
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as {
          input_type: string;
          output_dimension: number;
        };
        inputTypes.push(body.input_type);
        assert.equal(body.output_dimension, 1024);
        return Response.json({ data: [{ embedding: Array(1024).fill(0.1) }] });
      },
    });
    await provider.embedText("query", "query");
    await provider.embedText("document", "document");
    assert.deepEqual(inputTypes, ["query", "document"]);
  } finally {
    process.env = previous;
  }
});

test("embedTexts batches OpenAI, Voyage and Ollama inputs and reorders by index", async () => {
  const previous = { ...process.env };
  try {
    process.env.EMBEDDING_BASE_URL = "https://example.com/v1";
    process.env.EMBEDDING_MODEL = "text-embedding-3-small";
    process.env.EMBEDDING_API_KEY = "test-key";
    process.env.EMBEDDING_API_FORMAT = "openai";

    const v0 = Array.from({ length: 1024 }, () => 0.1);
    const v1 = Array.from({ length: 1024 }, () => 0.2);
    const openai = createEmbeddingProvider({
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        assert.deepEqual(body.input, ["Erster Text", "Zweiter Text"]);
        return Response.json({
          model: "text-embedding-3-small",
          // Deliberately returned out of order to verify index alignment.
          data: [
            { index: 1, embedding: v1 },
            { index: 0, embedding: v0 },
          ],
          usage: { total_tokens: 12 },
        });
      },
    });
    const batch = await openai.embedTexts(["Erster Text", "Zweiter Text"]);
    assert.deepEqual(batch, [v0, v1]);
    assert.equal(openai.cost().billedTokens, 12);

    process.env.EMBEDDING_API_FORMAT = "ollama";
    process.env.EMBEDDING_MODEL = "qwen3-embedding:0.6b";
    const ollama = createEmbeddingProvider({
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        assert.deepEqual(body.input, ["A", "B"]);
        return Response.json({ embeddings: [v0, v1] });
      },
    });
    assert.deepEqual(await ollama.embedTexts(["A", "B"]), [v0, v1]);

    const shortResponse = createEmbeddingProvider({
      fetch: async () => Response.json({ embeddings: [v0] }),
    });
    await assert.rejects(
      shortResponse.embedTexts(["A", "B"]),
      /returned 1 embeddings for 2 inputs/,
    );

    process.env.EMBEDDING_API_FORMAT = "openai";
    process.env.EMBEDDING_MODEL = "text-embedding-3-small";
    const shortOpenai = createEmbeddingProvider({
      fetch: async () =>
        Response.json({
          model: "text-embedding-3-small",
          data: [{ index: 0, embedding: v0 }],
        }),
    });
    await assert.rejects(
      shortOpenai.embedTexts(["A", "B"]),
      /returned 1 embeddings for 2 inputs/,
    );

    const dupIndexOpenai = createEmbeddingProvider({
      fetch: async () =>
        Response.json({
          model: "text-embedding-3-small",
          data: [
            { index: 0, embedding: v0 },
            { index: 0, embedding: v1 },
          ],
        }),
    });
    await assert.rejects(
      dupIndexOpenai.embedTexts(["A", "B"]),
      /invalid embedding indices/,
    );

    const outOfRangeOpenai = createEmbeddingProvider({
      fetch: async () =>
        Response.json({
          model: "text-embedding-3-small",
          data: [
            { index: 0, embedding: v0 },
            { index: 5, embedding: v1 },
          ],
        }),
    });
    await assert.rejects(
      outOfRangeOpenai.embedTexts(["A", "B"]),
      /invalid embedding indices/,
    );

    const badRequest = createEmbeddingProvider({
      fetch: async () => new Response("bad input", { status: 400 }),
    });
    await assert.rejects(
      badRequest.embedTexts(["A"]),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.status === 400 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 400 (bad input)",
    );
  } finally {
    process.env = previous;
  }
});

test("embedding provider surfaces redacted provider error details and skips HTML bodies", async () => {
  const previous = { ...process.env };
  try {
    process.env.EMBEDDING_BASE_URL = "https://example.com/v1";
    process.env.EMBEDDING_MODEL = "text-embedding-3-small";
    process.env.EMBEDDING_API_KEY = "test-key";
    process.env.EMBEDDING_API_FORMAT = "openai";

    const expiredKey = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          {
            error: {
              message:
                "Your API key has expired. Create a new API key to continue.",
              type: "invalid_request_error",
              code: "expired_secret_key",
            },
          },
          { status: 401 },
        ),
    });
    await assert.rejects(
      expiredKey.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.status === 401 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 401 (expired_secret_key: Your API key has expired. Create a new API key to continue.)",
    );

    const echoedKey = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          {
            error: {
              message:
                "Incorrect API key provided: sk-proj-abc123456789. You can find your API key at platform.openai.com.",
              code: "invalid_api_key",
            },
          },
          { status: 401 },
        ),
    });
    await assert.rejects(
      echoedKey.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        !error.message.includes("sk-proj-abc123456789") &&
        error.message.includes("invalid_api_key") &&
        error.message.includes("<redacted>"),
    );

    const voyageError = createEmbeddingProvider({
      fetch: async () =>
        Response.json({ detail: "Invalid API key" }, { status: 403 }),
    });
    await assert.rejects(
      voyageError.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.status === 403 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 403 (Invalid API key)",
    );

    const voyageEchoedKey = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          { detail: "Rejected key pa-abcdef1234567890abcd" },
          { status: 401 },
        ),
    });
    await assert.rejects(
      voyageEchoedKey.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        !error.message.includes("pa-abcdef1234567890abcd") &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 401 (Rejected key <redacted>)",
    );

    const ollamaError = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          { error: "model 'qwen3-embedding:0.6b' not found" },
          { status: 404 },
        ),
    });
    await assert.rejects(
      ollamaError.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.status === 404 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 404 (model 'qwen3-embedding:0.6b' not found)",
    );

    const rateLimitWithBody = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          {
            error: {
              code: "rate_limit_exceeded",
              message: "Rate limit reached for requests",
            },
          },
          { status: 429, headers: { "Retry-After": "3" } },
        ),
    });
    await assert.rejects(
      rateLimitWithBody.embedText("Hallo"),
      (error: unknown) =>
        error instanceof RateLimitedError &&
        error.retryAfterMs === 3000 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 429 (rate_limit_exceeded: Rate limit reached for requests)",
    );

    const htmlGatewayError = createEmbeddingProvider({
      fetch: async () =>
        new Response(
          "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>",
          {
            status: 502,
            headers: { "Content-Type": "text/html" },
          },
        ),
    });
    await assert.rejects(
      htmlGatewayError.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.status === 502 &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] failed: HTTP 502",
    );

    const hugeError = createEmbeddingProvider({
      fetch: async () =>
        Response.json({ error: { message: "x".repeat(500) } }, { status: 500 }),
    });
    await assert.rejects(
      hugeError.embedText("Hallo"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.message.endsWith("…)") &&
        error.message.length < 350,
    );

    const queryError = createEmbeddingProvider({
      fetch: async () =>
        Response.json(
          { error: { code: "model_not_found", message: "No such model" } },
          { status: 404 },
        ),
    });
    await assert.rejects(
      queryError.embedText("Hallo", "query"),
      (error: unknown) =>
        error instanceof EmbeddingRequestError &&
        error.message ===
          "Embedding provider [query model=text-embedding-3-small host=example.com] failed: HTTP 404 (model_not_found: No such model)",
    );

    const timeoutProvider = createEmbeddingProvider({
      fetch: async () => {
        throw new DOMException("aborted", "TimeoutError");
      },
    });
    await assert.rejects(
      timeoutProvider.embedText("Hallo"),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] request failed: timed out after 120000ms" &&
        error.cause instanceof DOMException &&
        error.cause.name === "TimeoutError",
    );

    const nonJsonProvider = createEmbeddingProvider({
      fetch: async () =>
        new Response("not-json", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
    });
    await assert.rejects(
      nonJsonProvider.embedText("Hallo"),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] returned non-JSON response" &&
        error.cause instanceof SyntaxError,
    );

    const nullBodyProvider = createEmbeddingProvider({
      fetch: async () => Response.json(null, { status: 200 }),
    });
    await assert.rejects(
      nullBodyProvider.embedText("Hallo"),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] returned an unexpected response",
    );

    const wrongModelProvider = createEmbeddingProvider({
      fetch: async () =>
        Response.json({
          model: "other-model",
          data: [{ embedding: Array(1024).fill(0.1) }],
        }),
    });
    await assert.rejects(
      wrongModelProvider.embedText("Hallo"),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] returned an unexpected model: got other-model",
    );

    const wrongDimProvider = createEmbeddingProvider({
      fetch: async () =>
        Response.json({
          model: "text-embedding-3-small",
          data: [{ embedding: [0.1, 0.2, 0.3] }],
        }),
    });
    await assert.rejects(
      wrongDimProvider.embedText("Hallo"),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Embedding provider [document model=text-embedding-3-small host=example.com] returned an invalid 1024-dimensional embedding (got length 3)",
    );
  } finally {
    process.env = previous;
  }
});

test(
  "hosted embedding smoke test",
  { skip: process.env.HOSTED_EMBEDDING_QA !== "1" },
  async () => {
    assert.equal((await embedText("Bundestag und Parlament")).length, 1024);
  },
);
