const LOCAL_HOST = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/;

export const READER_INVITE_COOKIE = "klarantwort_invite";
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type ReaderAccessMode = "auto" | "invite" | "disabled";

export type HeaderReader = {
  get(name: string): string | null;
};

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

// A request is local only when Host is loopback and X-Forwarded-Host (if set)
// is also loopback, so neither header can be spoofed to gain local privileges.
export function isLocalRequest(headers: HeaderReader): boolean {
  const host = firstHeaderValue(headers.get("host"));
  if (!host) return true;
  if (!isLocalHost(host)) return false;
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

export function buildAccessRedirectUrl(
  pathname: string,
  search: string,
  requestUrl: string,
  headers: HeaderReader,
): URL {
  const path = buildAccessRedirectPath(pathname, search);
  const host = effectiveRequestHost(headers) || new URL(requestUrl).host;
  const scheme = isSecureRequest(requestUrl, headers) ? "https" : "http";
  return new URL(path, `${scheme}://${host}`);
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

export function hasInviteCookieShape(headers: HeaderReader): boolean {
  return isValidInviteTokenFormat(
    parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE),
  );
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

  const forwardedProto = firstHeaderValue(
    request.headers.get("x-forwarded-proto"),
  ).toLowerCase();
  const urlProto = request.url.startsWith("https://")
    ? "https"
    : request.url.startsWith("http://")
      ? "http"
      : "";
  const scheme =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : urlProto;
  const originMatches = scheme
    ? origin === `${scheme}://${host}`
    : origin === `http://${host}` || origin === `https://${host}`;
  if (!originMatches) return false;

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
