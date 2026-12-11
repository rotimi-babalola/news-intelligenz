import { createHash } from "node:crypto";
import { createSingleFlight } from "../../in-flight";
import { parseRetryAfterMs, RateLimitedError } from "../../jobs/index";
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

// A repeated question should not pay for its query embedding again. Process
// local: a multi-instance deployment needs a shared cache (see #134). Bounded
// FIFO is enough because the working set is a reader session, not the corpus.
const QUERY_EMBEDDING_CACHE_LIMIT = 500;

function queryKey(text: string, indexId: string) {
  return `${indexId}\u0000${text.trim().replace(/\s+/g, " ").toLowerCase()}`;
}

export class EmbeddingRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const PROVIDER_ERROR_MAX_CHARS = 200;

function sanitizeProviderErrorDetail(raw: string): string | null {
  const collapsed = raw
    .replace(/\s+/g, " ")
    .replace(/\bBearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/\bsk-[A-Za-z0-9_.*-]+/g, "<redacted>")
    .trim();
  if (!collapsed) return null;
  return collapsed.length > PROVIDER_ERROR_MAX_CHARS
    ? `${collapsed.slice(0, PROVIDER_ERROR_MAX_CHARS - 1)}…`
    : collapsed;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function readProviderErrorDetail(
  response: Response,
): Promise<string | null> {
  let raw: string;
  try {
    raw = await response.text();
  } catch {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      error?:
        string | { code?: unknown; type?: unknown; message?: unknown } | null;
      detail?: unknown;
      message?: unknown;
    };
    if (typeof parsed.error === "string")
      return sanitizeProviderErrorDetail(parsed.error);
    if (parsed.error && typeof parsed.error === "object") {
      const code =
        nonEmptyString(parsed.error.code) ?? nonEmptyString(parsed.error.type);
      const message = nonEmptyString(parsed.error.message);
      if (code && message)
        return sanitizeProviderErrorDetail(`${code}: ${message}`);
      if (code || message)
        return sanitizeProviderErrorDetail((code ?? message)!);
    }
    const detail =
      nonEmptyString(parsed.detail) ?? nonEmptyString(parsed.message);
    return detail ? sanitizeProviderErrorDetail(detail) : null;
  } catch {
    if (trimmed.startsWith("<")) return null;
    return sanitizeProviderErrorDetail(trimmed);
  }
}

export function assertEmbedding(embedding: number[]) {
  if (
    !Array.isArray(embedding) ||
    embedding.length !== EMBEDDING_DIMENSIONS ||
    !embedding.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    ) ||
    !embedding.some((value) => value !== 0)
  )
    throw new Error(
      `Provider returned an invalid ${EMBEDDING_DIMENSIONS}-dimensional embedding`,
    );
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
    const prepared = texts.map((text) => embeddingInput(text, kind, config));
    const response = await (fetchImpl ?? globalThis.fetch)(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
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
      signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = await readProviderErrorDetail(response);
      const base = `Embedding provider failed: HTTP ${response.status}`;
      const message = detail ? `${base} (${detail})` : base;
      if (response.status === 429)
        throw new RateLimitedError(
          message,
          parseRetryAfterMs(response.headers.get("retry-after")) ?? 60_000,
        );
      throw new EmbeddingRequestError(message, response.status);
    }
    const body = (await response.json()) as {
      model?: string;
      embeddings?: number[][];
      data?: { index?: number; embedding: number[] }[];
      usage?: { total_tokens?: number };
    };
    if (body.model && body.model !== config.model)
      throw new Error("Embedding provider returned an unexpected model");
    let embeddings: (number[] | undefined)[];
    if (config.format === "ollama") {
      embeddings = Array.isArray(body.embeddings) ? body.embeddings : [];
      if (embeddings.length !== texts.length)
        throw new Error(
          `Embedding provider returned ${embeddings.length} embeddings for ${texts.length} inputs`,
        );
    } else {
      const items = Array.isArray(body.data) ? body.data : [];
      if (items.length !== texts.length)
        throw new Error(
          `Embedding provider returned ${items.length} embeddings for ${texts.length} inputs`,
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
          throw new Error(
            "Embedding provider returned invalid embedding indices",
          );
        seen.add(target);
        embeddings[target] = item?.embedding;
      }
    }
    const validated: number[][] = [];
    for (const embedding of embeddings) {
      assertEmbedding(embedding ?? []);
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
    ): Promise<number[]> {
      const config = loadConfig();
      if (kind !== "query") {
        const [embedding] = await requestEmbeddings([text], kind, config);
        return embedding!;
      }
      const cacheKey = queryKey(text, config.indexId);
      const cached = queryEmbeddings.get(cacheKey);
      if (cached) {
        cachedQueries++;
        return cached;
      }
      return coalesce(cacheKey, async () => {
        const [embedding] = await requestEmbeddings([text], kind, config);
        if (queryEmbeddings.size >= QUERY_EMBEDDING_CACHE_LIMIT) {
          const oldest = queryEmbeddings.keys().next().value;
          if (oldest !== undefined) queryEmbeddings.delete(oldest);
        }
        queryEmbeddings.set(cacheKey, embedding!);
        return embedding!;
      });
    },
  };
}

const defaultProvider = createEmbeddingProvider();

export function embeddingCost() {
  return defaultProvider.cost();
}

export function embedText(
  text: string,
  kind: "query" | "document" = "document",
): Promise<number[]> {
  return defaultProvider.embedText(text, kind);
}

export function embedTexts(
  texts: string[],
  kind: "query" | "document" = "document",
): Promise<number[][]> {
  return defaultProvider.embedTexts(texts, kind);
}
