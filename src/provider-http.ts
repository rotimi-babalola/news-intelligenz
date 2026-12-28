import { parseRetryAfterMs, RateLimitedError } from "./jobs/index";

const PROVIDER_ERROR_MAX_CHARS = 200;
const PROVIDER_ERROR_MAX_BYTES = 16_384;
const DEFAULT_RATE_LIMIT_RETRY_MS = 60_000;
const MIN_EXACT_SECRET_LENGTH = 6;

function sanitizeDetail(
  raw: string,
  secrets?: readonly (string | undefined)[],
): string | null {
  let cleaned = raw
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\bBearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/\bApiKey\s+\S+/gi, "ApiKey <redacted>")
    .replace(/\bsk-[A-Za-z0-9_.*-]+/g, "<redacted>")
    .replace(/\bpa-[A-Za-z0-9_.*-]{16,}/g, "<redacted>");

  for (const secret of secrets ?? []) {
    if (secret && secret.length >= MIN_EXACT_SECRET_LENGTH) {
      cleaned = cleaned.replaceAll(secret, "<redacted>");
    }
  }

  cleaned = cleaned.trim();
  if (!cleaned) return null;
  return cleaned.length > PROVIDER_ERROR_MAX_CHARS
    ? `${cleaned.slice(0, PROVIDER_ERROR_MAX_CHARS - 1)}…`
    : cleaned;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const body = response.body;
  if (!body) return response.text();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let result = "";
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - bytesRead;
      if (value.byteLength > remaining) {
        result += decoder.decode(value.subarray(0, remaining), {
          stream: true,
        });
        truncated = true;
        break;
      }
      bytesRead += value.byteLength;
      result += decoder.decode(value, { stream: true });
      if (bytesRead >= maxBytes) {
        truncated = true;
        break;
      }
    }
    result += decoder.decode();
    return result;
  } finally {
    if (truncated) {
      await reader.cancel().catch(() => {});
    } else {
      reader.releaseLock();
    }
  }
}

async function readProviderErrorDetail(
  response: Response,
  secrets?: readonly (string | undefined)[],
): Promise<string | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (/\btext\/html\b/i.test(contentType)) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  let raw: string;
  try {
    raw = await readBoundedText(response, PROVIDER_ERROR_MAX_BYTES);
  } catch {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    if (trimmed.startsWith("<")) return null;
    return sanitizeDetail(trimmed, secrets);
  }

  if (typeof parsed === "string") return sanitizeDetail(parsed, secrets);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;

  const record = parsed as {
    error?:
      string | { code?: unknown; type?: unknown; message?: unknown } | null;
    detail?: unknown;
    message?: unknown;
  };
  if (typeof record.error === "string")
    return sanitizeDetail(record.error, secrets);
  if (record.error && typeof record.error === "object") {
    const code =
      nonEmptyString(record.error.code) ?? nonEmptyString(record.error.type);
    const message = nonEmptyString(record.error.message);
    if (code && message) return sanitizeDetail(`${code}: ${message}`, secrets);
    if (code || message) return sanitizeDetail((code ?? message)!, secrets);
  }
  const detail =
    nonEmptyString(record.detail) ?? nonEmptyString(record.message);
  return detail ? sanitizeDetail(detail, secrets) : null;
}

function formatFetchFailure(
  cause: unknown,
  timeoutMs?: number,
  secrets?: readonly (string | undefined)[],
): string {
  if (cause instanceof Error) {
    if (cause.name === "TimeoutError") {
      return timeoutMs === undefined
        ? "request timed out"
        : `timed out after ${timeoutMs}ms`;
    }
    if (cause.name === "AbortError") return "request aborted";

    const base = cause.message || cause.name;
    const nested = (cause as { cause?: unknown }).cause;
    let combined = base;
    if (nested instanceof Error) {
      const nestedCode = (nested as { code?: unknown }).code;
      const nestedText =
        nonEmptyString(nested.message) ?? nonEmptyString(nestedCode);
      if (nestedText && !base.includes(nestedText)) {
        combined = `${base}: ${nestedText}`;
      } else if (
        typeof nestedCode === "string" &&
        nestedCode &&
        !combined.includes(nestedCode)
      ) {
        combined = `${combined} (${nestedCode})`;
      }
    }
    return sanitizeDetail(combined, secrets) ?? "request failed";
  }
  return sanitizeDetail(String(cause), secrets) ?? "request failed";
}

function buildSignal(
  signal: AbortSignal | null | undefined,
  timeoutMs: number | undefined,
): AbortSignal | undefined {
  if (timeoutMs === undefined) return signal ?? undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function fetchProviderJson(
  url: string | URL,
  {
    init,
    fetchFn = globalThis.fetch,
    label,
    timeoutMs,
    secrets,
    allowNotFound = false,
    httpError,
  }: {
    init?: RequestInit;
    fetchFn?: typeof globalThis.fetch;
    label: string;
    timeoutMs?: number;
    secrets?: readonly (string | undefined)[];
    allowNotFound?: boolean;
    httpError?: (message: string, status: number) => Error;
  },
): Promise<unknown> {
  const signal = buildSignal(init?.signal, timeoutMs);
  let response: Response;
  try {
    response = await fetchFn(url, {
      ...init,
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    throw new Error(
      `${label} request failed: ${formatFetchFailure(cause, timeoutMs, secrets)}`,
      { cause },
    );
  }
  if (allowNotFound && response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    const detail = await readProviderErrorDetail(response, secrets);
    const base = `${label} failed: HTTP ${response.status}`;
    const message = detail ? `${base} (${detail})` : base;
    if (response.status === 429) {
      throw new RateLimitedError(
        message,
        parseRetryAfterMs(response.headers.get("retry-after")) ??
          DEFAULT_RATE_LIMIT_RETRY_MS,
      );
    }
    throw httpError ? httpError(message, response.status) : new Error(message);
  }
  try {
    return (await response.json()) as unknown;
  } catch (cause) {
    throw new Error(`${label} returned non-JSON response`, { cause });
  }
}
