const LOCAL_HOST = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/;
const INTERNAL_BIND_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?$/;
const SAFE_HOST = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

export const READER_INVITE_COOKIE = "klarantwort_invite";
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type ReaderAccessMode = "auto" | "invite" | "public" | "disabled";

export type ReaderAccessErrorCode =
  "forbidden" | "unauthorized" | "service_paused";

export const READER_RATE_LIMIT_REASONS = [
  "burst",
  "concurrency",
  "personal_daily",
  "capacity",
] as const;

export type ReaderRateLimitReason = (typeof READER_RATE_LIMIT_REASONS)[number];

export function isReaderRateLimitReason(
  value: unknown,
): value is ReaderRateLimitReason {
  return (
    typeof value === "string" &&
    READER_RATE_LIMIT_REASONS.includes(value as ReaderRateLimitReason)
  );
}

export function resolveRateLimitReason(value: unknown): ReaderRateLimitReason {
  return isReaderRateLimitReason(value) ? value : "capacity";
}

export function isRetryableRateLimitReason(
  reason: ReaderRateLimitReason | undefined,
): boolean {
  return reason === "burst" || reason === "concurrency";
}

export type ReaderQuotaConsume =
  "none" | "burst" | "question" | "question_upgrade";

export type PreDbAccessResult =
  | { status: "allowed"; inviteId: null }
  | { status: "check_global_quota" }
  | { status: "service_paused" }
  | { status: "unauthorized" }
  | { status: "verify_cookie"; token: string };

export type HeaderReader = {
  get(name: string): string | null;
};

const ACCESS_ERROR_RESPONSES: Record<
  ReaderAccessErrorCode,
  { status: number; message: string }
> = {
  forbidden: { status: 403, message: "Same-origin request required." },
  unauthorized: { status: 401, message: "An active invite is required." },
  service_paused: {
    status: 503,
    message: "Klarantwort is temporarily paused.",
  },
};

const RATE_LIMIT_MESSAGES: Record<ReaderRateLimitReason, string> = {
  burst:
    "You are sending requests too quickly. Please wait a moment and try again.",
  concurrency:
    "Another answer is still loading. Please wait a moment and try again.",
  personal_daily:
    "You have used all of your questions for today. Your allowance resets tomorrow (UTC), and cited /source pages remain available.",
  capacity:
    "Klarantwort has reached its capacity for now. Cited /source pages remain available — please try again later.",
};

export function readerAccessErrorJson(code: ReaderAccessErrorCode) {
  const { status, message } = ACCESS_ERROR_RESPONSES[code];
  return { body: { error: { code, message } }, status };
}

export function readerRateLimitErrorJson(reason: ReaderRateLimitReason) {
  return {
    body: {
      error: {
        code: "rate_limited" as const,
        reason,
        message: RATE_LIMIT_MESSAGES[reason],
      },
    },
    status: 429,
  };
}

function firstHeaderValue(value: string | null | undefined): string {
  return value?.split(",")[0]?.trim() ?? "";
}

function isLocalHost(host: string): boolean {
  return LOCAL_HOST.test(host);
}

// A request is local only when Host is explicitly loopback and X-Forwarded-Host
// (if set) is also loopback, failing closed whenever Host is absent so neither
// missing nor spoofed headers can grant local operator privileges.
export function isLocalRequest(headers: HeaderReader): boolean {
  const host = firstHeaderValue(headers.get("host"));
  if (!host || !isLocalHost(host)) return false;
  const forwarded = firstHeaderValue(headers.get("x-forwarded-host"));
  return !forwarded || isLocalHost(forwarded);
}

export function positiveEnvInt(
  value: string | undefined,
  fallback: number,
  max = 10_000,
): number {
  if (!value || !/^\d+$/.test(value.trim())) return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= max) return parsed;
  return fallback;
}

export function readAccessMode(
  env: Record<string, string | undefined> = process.env,
): ReaderAccessMode {
  const raw = env.READER_ACCESS_MODE?.trim().toLowerCase();
  if (
    raw === "invite" ||
    raw === "public" ||
    raw === "disabled" ||
    raw === "auto"
  ) {
    return raw;
  }
  return "auto";
}

export function requiresReaderInvite(
  headers: HeaderReader,
  mode: ReaderAccessMode = readAccessMode(),
): boolean {
  if (mode === "invite" || mode === "disabled") return true;
  if (mode === "public") return false;
  return !isLocalRequest(headers);
}

export function evaluatePreDbAccess(
  headers: HeaderReader,
  mode: ReaderAccessMode = readAccessMode(),
  consume: ReaderQuotaConsume = "none",
): PreDbAccessResult {
  if (mode === "disabled") return { status: "service_paused" };
  if (mode === "public") {
    return consume === "none"
      ? { status: "allowed", inviteId: null }
      : { status: "check_global_quota" };
  }
  if (!requiresReaderInvite(headers, mode)) {
    return { status: "allowed", inviteId: null };
  }
  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  if (!isValidInviteTokenFormat(token)) return { status: "unauthorized" };
  return { status: "verify_cookie", token };
}

export function sanitizeAccessNext(value: string | null | undefined): string {
  if (!value) return "/";
  const trimmed = value.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\r\n\0]/.test(trimmed)
  ) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, "http://klarantwort.local");
    if (parsed.origin !== "http://klarantwort.local") return "/";
    if (parsed.pathname === "/") return "/";
    if (parsed.pathname === "/ask") return `/ask${parsed.search}`;
    return "/";
  } catch {
    return "/";
  }
}

export function buildAccessRedirectPath(pathname: string, search = ""): string {
  const safe = sanitizeAccessNext(`${pathname}${search}`);
  if (safe === "/") return "/access";
  return `/access?next=${encodeURIComponent(safe)}`;
}

function parseHttpOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function effectiveRequestOrigin(
  requestUrl: string,
  headers: HeaderReader,
): string | null {
  const host = firstHeaderValue(headers.get("host"));
  const forwarded = firstHeaderValue(headers.get("x-forwarded-host"));
  const candidate =
    host && !INTERNAL_BIND_HOST.test(host)
      ? host
      : forwarded && SAFE_HOST.test(forwarded)
        ? forwarded
        : host;
  if (!candidate || !SAFE_HOST.test(candidate)) return null;
  const scheme = isSecureRequest(requestUrl, headers) ? "https" : "http";
  try {
    return new URL(`${scheme}://${candidate}`).origin;
  } catch {
    return null;
  }
}

export function readRedirectOrigin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  return parseHttpOrigin(env.REDIRECT_TO_ORIGIN);
}

export function buildCanonicalRedirectUrl(
  pathname: string,
  search: string,
  requestUrl: string,
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): URL | null {
  const targetOrigin = readRedirectOrigin(env);
  if (!targetOrigin) return null;

  const currentOrigin = effectiveRequestOrigin(requestUrl, headers);
  if (currentOrigin === targetOrigin) return null;

  const safePath =
    pathname.startsWith("/") &&
    !pathname.startsWith("//") &&
    !pathname.includes("\\")
      ? pathname
      : "/";
  const destination = new URL(targetOrigin);
  destination.pathname = safePath;
  if (safePath === pathname && search.startsWith("?")) {
    destination.search = search;
  }
  return destination;
}

// Next.js proxy middleware requires an absolute URL for redirects. Prefer an
// explicit READER_PUBLIC_ORIGIN if configured, otherwise trust Host when it is
// already a public hostname (ignoring spoofed X-Forwarded-Host) and only fall
// back to a syntax-validated X-Forwarded-Host when Host is an internal bind
// address like 0.0.0.0:10000 behind a reverse proxy.
export function buildAccessRedirectUrl(
  pathname: string,
  search: string,
  requestUrl: string,
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): URL {
  const path = buildAccessRedirectPath(pathname, search);
  const origin =
    parseHttpOrigin(env.READER_PUBLIC_ORIGIN) ??
    effectiveRequestOrigin(requestUrl, headers) ??
    requestUrl;
  return new URL(path, origin);
}

export function parseCookieValue(
  cookieHeader: string | null | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export function isValidInviteTokenFormat(
  token: string | null | undefined,
): token is string {
  return Boolean(token && INVITE_TOKEN_PATTERN.test(token));
}

export function isSecureRequest(
  requestUrl: string | undefined,
  headers: HeaderReader,
): boolean {
  const proto = firstHeaderValue(
    headers.get("x-forwarded-proto"),
  ).toLowerCase();
  if (proto === "https") return true;
  if (proto === "http") return false;
  return Boolean(requestUrl?.startsWith("https://"));
}

export function formatHttpOnlyCookie(
  name: string,
  value: string,
  maxAge: number,
  secure: boolean,
): string {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

function formatInviteCookie(value: string, maxAge: number, secure: boolean) {
  return formatHttpOnlyCookie(READER_INVITE_COOKIE, value, maxAge, secure);
}

export function buildInviteCookieHeader(
  token: string,
  secure: boolean,
): string {
  return formatInviteCookie(token, COOKIE_MAX_AGE_SECONDS, secure);
}

export function buildClearInviteCookieHeader(secure: boolean): string {
  return formatInviteCookie("", 0, secure);
}

// Reverse-proxy-aware same-origin CSRF check for reader POST/DELETE routes.
// JSON endpoints require application/json; /api/access may also accept native
// HTML form posts for progressive enhancement when JavaScript is disabled.
export function isSameOriginRequest(
  request: Request,
  options: { allowFormContentType?: boolean } = {},
): boolean {
  const expectedOrigin = effectiveRequestOrigin(request.url, request.headers);
  const origin = request.headers.get("origin");
  if (!expectedOrigin || !origin) return false;

  if (origin !== expectedOrigin) return false;

  if (request.method === "DELETE") return true;

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.startsWith("application/json")) return true;
  if (
    options.allowFormContentType &&
    (contentType.startsWith("application/x-www-form-urlencoded") ||
      contentType.startsWith("multipart/form-data"))
  ) {
    return true;
  }
  return false;
}
