const PROVIDER_ERROR_MAX_CHARS = 200;

function sanitizeProviderErrorDetail(raw: string): string | null {
  const collapsed = raw
    .replace(/\s+/g, " ")
    .replace(/\bBearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/\bApiKey\s+\S+/gi, "ApiKey <redacted>")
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

export function formatFetchFailure(cause: unknown, timeoutMs?: number): string {
  if (
    cause instanceof Error &&
    (cause.name === "TimeoutError" || cause.name === "AbortError")
  ) {
    return timeoutMs === undefined
      ? "request timed out"
      : `timed out after ${timeoutMs}ms`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

export async function readProviderErrorDetail(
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
