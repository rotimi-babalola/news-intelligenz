const LOCAL_HOST = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/;
const INTERNAL_BIND_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?$/;
const SAFE_HOST = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

export const READER_INVITE_COOKIE = "klarantwort_invite";
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type ReaderAccessMode = "auto" | "invite" | "disabled";

export type ReaderAccessErrorCode =
  "forbidden" | "unauthorized" | "rate_limited" | "service_paused";

export type PreDbAccessResult =
  | { status: "allowed"; inviteId: null }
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
  rate_limited: {
    status: 429,
    message: "The preview question limit has been reached for now.",
  },
  service_paused: {
    status: 503,
    message: "Klarantwort is temporarily paused.",
  },
};

export function readerAccessErrorJson(code: ReaderAccessErrorCode) {
  const { status, message } = ACCESS_ERROR_RESPONSES[code];
  return { body: { error: { code, message } }, status };
}

function firstHeaderValue(value: string | null | undefined): string {
  return value?.split(",")[0]?.trim() ?? "";
}

function isLocalHost(host: string): boolean {
  return LOCAL_HOST.test(host);
}

function effectiveRequestHost(headers: HeaderReader): string {
  return (
    firstHeaderValue(headers.get("x-forwarded-host")) ||
    firstHeaderValue(headers.get("host"))
  );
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

export function readAccessMode(
  env: Record<string, string | undefined> = process.env,
): ReaderAccessMode {
  const raw = env.READER_ACCESS_MODE?.trim().toLowerCase();
  if (raw === "invite" || raw === "disabled" || raw === "auto") return raw;
  return "auto";
}

export function requiresReaderInvite(
  headers: HeaderReader,
  mode: ReaderAccessMode = readAccessMode(),
): boolean {
  if (mode === "invite" || mode === "disabled") return true;
  return !isLocalRequest(headers);
}

export function evaluatePreDbAccess(
  headers: HeaderReader,
  mode: ReaderAccessMode = readAccessMode(),
): PreDbAccessResult {
  if (mode === "disabled") return { status: "service_paused" };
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

function resolvePublicHost(headers: HeaderReader): string {
  const host = firstHeaderValue(headers.get("host"));
  const forwarded = firstHeaderValue(headers.get("x-forwarded-host"));
  return host && !INTERNAL_BIND_HOST.test(host)
    ? host
    : forwarded && SAFE_HOST.test(forwarded)
      ? forwarded
      : host;
}

function effectiveRequestOrigin(
  requestUrl: string,
  headers: HeaderReader,
): string | null {
  const candidate = resolvePublicHost(headers);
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
  const raw = env.REDIRECT_TO_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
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
  if (
    currentOrigin &&
    currentOrigin.toLowerCase() === targetOrigin.toLowerCase()
  ) {
    return null;
  }

  const safePath =
    pathname.startsWith("/") &&
    !pathname.startsWith("//") &&
    !pathname.includes("\\")
      ? pathname
      : "/";
  try {
    const destination = new URL(`${safePath}${search}`, targetOrigin);
    if (destination.origin !== targetOrigin) return null;
    return destination;
  } catch {
    return null;
  }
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
  const configuredOrigin = env.READER_PUBLIC_ORIGIN?.trim();
  if (configuredOrigin) {
    try {
      const origin = new URL(configuredOrigin).origin;
      return new URL(path, origin);
    } catch {
      // Fall through to validated request host.
    }
  }

  const candidate = resolvePublicHost(headers);
  const scheme = isSecureRequest(requestUrl, headers) ? "https" : "http";
  if (candidate && SAFE_HOST.test(candidate)) {
    try {
      return new URL(path, `${scheme}://${candidate}`);
    } catch {
      // Fall through to requestUrl origin.
    }
  }
  return new URL(path, requestUrl);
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

function formatInviteCookie(value: string, maxAge: number, secure: boolean) {
  return [
    `${READER_INVITE_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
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
  const host = effectiveRequestHost(request.headers);
  const origin = request.headers.get("origin");
  if (!host || !origin) return false;

  const scheme = isSecureRequest(request.url, request.headers)
    ? "https"
    : "http";
  if (origin !== `${scheme}://${host}`) return false;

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
