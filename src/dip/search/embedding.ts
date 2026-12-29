import { createHash } from "node:crypto";
import { createSingleFlight } from "../../in-flight";
import { fetchProviderJson } from "../../provider-http";
import {
  DOCUMENT_INSTRUCTION,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBEDDING_TIMEOUT_MS,
  QUERY_INSTRUCTION,
} from "../constants";

export function embeddingConfig() {
  const format = process.env.EMBEDDING_API_FORMAT?.trim() || "openai";
  if (format !== "openai" && format !== "ollama" && format !== "voyage")
    throw new Error("EMBEDDING_API_FORMAT must be openai, ollama, or voyage");
  if (format === "voyage" && !process.env.EMBEDDING_BASE_URL?.trim())
    throw new Error("EMBEDDING_BASE_URL is required for Voyage");
  const port = Number(process.env.OLLAMA_PORT || "11434");
  const model = process.env.EMBEDDING_MODEL?.trim() || EMBEDDING_MODEL;
  const baseUrl = (
    process.env.EMBEDDING_BASE_URL?.trim() ||
    (format === "ollama"
      ? `http://127.0.0.1:${port}`
      : "https://api.openai.com/v1")
  ).replace(/\/$/, "");
  const documentInstruction =
    process.env.EMBEDDING_DOCUMENT_INSTRUCTION ?? DOCUMENT_INSTRUCTION;
  const queryInstruction =
    process.env.EMBEDDING_QUERY_INSTRUCTION ??
    (format === "ollama" ? QUERY_INSTRUCTION : "");
  const identity = createHash("sha256")
    .update(
      JSON.stringify([
        format,
        baseUrl,
        model,
        EMBEDDING_DIMENSIONS,
        documentInstruction,
        queryInstruction,
      ]),
    )
    .digest("hex")
    .slice(0, 12);
  return {
    model,
    indexId:
      process.env.EMBEDDING_INDEX_ID?.trim() ||
      `${format}:${model}:${identity}`,
    baseUrl,
    apiKey:
      process.env.EMBEDDING_API_KEY?.trim() ||
      (format === "openai" && baseUrl === "https://api.openai.com/v1"
        ? process.env.OPENAI_API_KEY?.trim()
        : undefined),
    format,
    documentInstruction,
    queryInstruction,
  };
}

export type EmbeddingConfig = ReturnType<typeof embeddingConfig>;

export function embeddingInput(
  text: string,
  kind: "query" | "document",
  config = embeddingConfig(),
) {
  const instruction =
    kind === "query" ? config.queryInstruction : config.documentInstruction;
  if (!instruction) return text;
  return kind === "query"
    ? `Instruct: ${instruction}\nQuery:${text}`
    : `Instruct: ${instruction}\nDocument:${text}`;
}

// A repeated question should not pay for its query embedding again. The L1
// cache is shared via globalThis across Next.js route-handler and RSC bundles;
// callers may also pass a persistent store (PostgreSQL `query_embeddings`) so
// reloads and restarts stay cache hits without charging daily quota.
const QUERY_EMBEDDING_CACHE_LIMIT = 500;

type QueryEmbeddingStore = {
  load(key: string): Promise<number[] | null>;
  save(key: string, embedding: number[]): Promise<void>;
};

function queryKey(text: string, config: EmbeddingConfig) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        config.indexId,
        config.model,
        EMBEDDING_DIMENSIONS,
        config.queryInstruction,
        text.trim().replace(/\s+/g, " ").toLowerCase(),
      ]),
    )
    .digest("hex");
}

export class EmbeddingRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function assertEmbedding(embedding: number[], context?: string) {
  if (
    !Array.isArray(embedding) ||
    embedding.length !== EMBEDDING_DIMENSIONS ||
    !embedding.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    ) ||
    !embedding.some((value) => value !== 0)
  ) {
    const lengthDetail = Array.isArray(embedding)
      ? ` (got length ${embedding.length})`
      : "";
    throw new Error(
      `${context ?? "Provider"} returned an invalid ${EMBEDDING_DIMENSIONS}-dimensional embedding${lengthDetail}`,
    );
  }
}

export function createEmbeddingProvider({
  fetch: fetchImpl,
  config: loadConfig = embeddingConfig,
}: {
  fetch?: typeof globalThis.fetch;
  config?: () => EmbeddingConfig;
} = {}) {
  let billedTokens = 0;
  let unmeteredRequests = 0;
  let cachedQueries = 0;
  const queryEmbeddings = new Map<string, number[]>();
  const coalesce = createSingleFlight();

  function rememberQueryEmbedding(key: string, embedding: number[]) {
    if (queryEmbeddings.size >= QUERY_EMBEDDING_CACHE_LIMIT) {
      const oldest = queryEmbeddings.keys().next().value;
      if (oldest !== undefined) queryEmbeddings.delete(oldest);
    }
    queryEmbeddings.set(key, embedding);
  }

  async function requestEmbeddings(
    texts: string[],
    kind: "query" | "document",
    config: EmbeddingConfig,
  ): Promise<number[][]> {
    if (!texts.length) return [];
    if (config.baseUrl === "https://api.openai.com/v1" && !config.apiKey)
      throw new Error("OPENAI_API_KEY or EMBEDDING_API_KEY is required");
    const port = Number(process.env.OLLAMA_PORT || "11434");
    if (
      config.format === "ollama" &&
      !process.env.EMBEDDING_BASE_URL?.trim() &&
      (!Number.isInteger(port) || port < 1 || port > 65535)
    )
      throw new Error("OLLAMA_PORT must be a valid TCP port");
    const url = new URL(
      config.format === "ollama" ? "api/embed" : "embeddings",
      `${config.baseUrl.replace(/\/$/, "")}/`,
    );
    if (
      url.protocol !== "https:" &&
      url.hostname !== "127.0.0.1" &&
      url.hostname !== "localhost"
    )
      throw new Error("Remote embedding endpoints must use HTTPS");
    const label = `Embedding provider [${kind} model=${config.model} host=${url.host}]`;
    const prepared = texts.map((text) => embeddingInput(text, kind, config));
    const rawBody = await fetchProviderJson(url, {
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(config.apiKey
            ? { Authorization: `Bearer ${config.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model: config.model,
          input: prepared.length === 1 ? prepared[0] : prepared,
          ...(config.format === "ollama"
            ? { truncate: false }
            : config.format === "voyage"
              ? {
                  input_type: kind,
                  output_dimension: EMBEDDING_DIMENSIONS,
                  truncation: false,
                }
              : {
                  dimensions: EMBEDDING_DIMENSIONS,
                  encoding_format: "float",
                }),
        }),
      },
      fetchFn: fetchImpl,
      label,
      timeoutMs: EMBEDDING_TIMEOUT_MS,
      secrets: [config.apiKey],
      httpError: (message, status) =>
        new EmbeddingRequestError(message, status),
    });
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw new Error(`${label} returned an unexpected response`);
    }
    const body = rawBody as {
      model?: string;
      embeddings?: number[][];
      data?: { index?: number; embedding: number[] }[];
      usage?: { total_tokens?: number };
    };
    if (
      typeof body.model === "string" &&
      body.model &&
      body.model !== config.model
    )
      throw new Error(
        `${label} returned an unexpected model: got ${body.model}`,
      );
    let embeddings: (number[] | undefined)[];
    if (config.format === "ollama") {
      embeddings = Array.isArray(body.embeddings) ? body.embeddings : [];
      if (embeddings.length !== texts.length)
        throw new Error(
          `${label} returned ${embeddings.length} embeddings for ${texts.length} inputs`,
        );
    } else {
      const items = Array.isArray(body.data) ? body.data : [];
      if (items.length !== texts.length)
        throw new Error(
          `${label} returned ${items.length} embeddings for ${texts.length} inputs`,
        );
      embeddings = new Array<number[] | undefined>(texts.length);
      const seen = new Set<number>();
      for (const [position, item] of items.entries()) {
        const target = item?.index === undefined ? position : item.index;
        if (
          typeof target !== "number" ||
          !Number.isInteger(target) ||
          target < 0 ||
          target >= texts.length ||
          seen.has(target)
        )
          throw new Error(`${label} returned invalid embedding indices`);
        seen.add(target);
        embeddings[target] = item?.embedding;
      }
    }
    const validated: number[][] = [];
    for (const embedding of embeddings) {
      assertEmbedding(embedding ?? [], label);
      validated.push(embedding!);
    }
    if (typeof body.usage?.total_tokens === "number")
      billedTokens += body.usage.total_tokens;
    else unmeteredRequests++;
    return validated;
  }

  return {
    cost() {
      const price = Number(process.env.EMBEDDING_PRICE_PER_MILLION_TOKENS);
      return {
        billedTokens,
        unmeteredRequests,
        cachedQueries,
        estimatedCost:
          unmeteredRequests === 0 && Number.isFinite(price) && price > 0
            ? (billedTokens * price) / 1_000_000
            : null,
      };
    },

    async embedTexts(
      texts: string[],
      kind: "query" | "document" = "document",
    ): Promise<number[][]> {
      const config = loadConfig();
      return requestEmbeddings(texts, kind, config);
    },

    async embedText(
      text: string,
      kind: "query" | "document" = "document",
      options: {
        beforeSpend?: () => Promise<void>;
        store?: QueryEmbeddingStore;
      } = {},
    ): Promise<number[]> {
      const config = loadConfig();
      if (kind !== "query") {
        await options.beforeSpend?.();
        const [embedding] = await requestEmbeddings([text], kind, config);
        return embedding!;
      }
      const cacheKey = queryKey(text, config);
      const cached = queryEmbeddings.get(cacheKey);
      if (cached) {
        cachedQueries++;
        return cached;
      }
      return coalesce.guarded(cacheKey, {
        check: async () => {
          const hit = queryEmbeddings.get(cacheKey);
          if (hit) {
            cachedQueries++;
            return { hit: true, value: hit };
          }
          if (options.store) {
            try {
              const persisted = await options.store.load(cacheKey);
              if (persisted !== null) {
                assertEmbedding(persisted, "Query embedding cache");
                rememberQueryEmbedding(cacheKey, persisted);
                cachedQueries++;
                return { hit: true, value: persisted };
              }
            } catch (cause) {
              console.error("Failed to read query embedding cache", cause);
            }
          }
          return { hit: false };
        },
        beforeSpend: options.beforeSpend,
        run: async () => {
          const [embedding] = await requestEmbeddings([text], kind, config);
          rememberQueryEmbedding(cacheKey, embedding!);
          if (options.store) {
            try {
              await options.store.save(cacheKey, embedding!);
            } catch (cause) {
              // Cache persistence is best-effort: never discard a paid embedding.
              console.error("Failed to save query embedding cache", cause);
            }
          }
          return embedding!;
        },
      });
    },
  };
}

// Store the default provider on globalThis so separate Next.js route-handler
// and RSC bundles share one L1 query-embedding cache and single-flight map
// (mirroring sharedDatabase in src/db.ts and getDefaultPublicLimiter).
const globalForEmbedding = globalThis as typeof globalThis & {
  __klarantwortEmbeddingProvider?: ReturnType<typeof createEmbeddingProvider>;
};

function getDefaultEmbeddingProvider() {
  if (!globalForEmbedding.__klarantwortEmbeddingProvider) {
    globalForEmbedding.__klarantwortEmbeddingProvider =
      createEmbeddingProvider();
  }
  return globalForEmbedding.__klarantwortEmbeddingProvider;
}

export function embeddingCost() {
  return getDefaultEmbeddingProvider().cost();
}

export function embedText(
  text: string,
  kind: "query" | "document" = "document",
  options?: {
    beforeSpend?: () => Promise<void>;
    store?: QueryEmbeddingStore;
  },
): Promise<number[]> {
  return getDefaultEmbeddingProvider().embedText(text, kind, options);
}

export function embedTexts(
  texts: string[],
  kind: "query" | "document" = "document",
): Promise<number[][]> {
  return getDefaultEmbeddingProvider().embedTexts(texts, kind);
}
