import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildAccessRedirectUrl,
  buildCanonicalRedirectUrl,
  evaluatePreDbAccess,
  isLocalRequest,
  readerAccessErrorJson,
} from "./src/reader/access-policy";
import { isTurnstileActive } from "./src/reader/bot-verification";

const PUBLIC_READER_SOURCE_PATH =
  /^\/source\/(?:step|proceeding|document)\/\d+\/?$/;
const READ_ONLY_READER_PAGES = new Set(["/", "/ask", "/ask/"]);
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

type RouteAccess =
  "public-reader-source" | "reader-access" | "reader-app" | "operator-only";

function applySecurityHeaders(
  response: NextResponse,
  { enableTurnstileCsp = false }: { enableTurnstileCsp?: boolean } = {},
): NextResponse {
  // Next.js needs its own inline bootstrap scripts and, in dev, eval + the HMR socket.
  const scriptSrcParts = ["'self'", "'unsafe-inline'"];
  if (process.env.NODE_ENV !== "production")
    scriptSrcParts.push("'unsafe-eval'");
  if (enableTurnstileCsp) scriptSrcParts.push(TURNSTILE_ORIGIN);
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      `script-src ${scriptSrcParts.join(" ")}`,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data:",
      "connect-src 'self' ws: wss:",
      ...(enableTurnstileCsp ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  // `same-origin` strips Referer on all external links (e.g. official PDFs)
  // while preserving genuine same-origin `Origin` headers on native form POSTs.
  response.headers.set("Referrer-Policy", "same-origin");
  return response;
}

// Explicit access separation decided with #134, #151, and #207:
// - Cited source views are read-only public reader routes (zero model spend).
// - /access and /api/access allow invited readers to unlock or end a session.
// - Model-spending reader routes require an active invite session outside
//   localhost (or whenever READER_ACCESS_MODE=invite), are open to readers in
//   READER_ACCESS_MODE=public (capped by ReaderUsageDay inside handlers), and
//   pause with 503 / localized notice under READER_ACCESS_MODE=disabled;
//   authoritative DB checks run inside the route/page handlers.
// - Operator/admin routes and dev fixtures stay strictly local/private even
//   when a valid reader invite cookie is present.
export function classifyRoute(pathname: string, method: string): RouteAccess {
  if (
    (method === "GET" || method === "HEAD") &&
    PUBLIC_READER_SOURCE_PATH.test(pathname)
  ) {
    return "public-reader-source";
  }
  if (
    ((method === "GET" || method === "HEAD") &&
      (pathname === "/access" || pathname === "/access/")) ||
    ((method === "POST" || method === "DELETE") &&
      pathname === "/api/access") ||
    (method === "POST" && pathname === "/api/verify-human")
  ) {
    return "reader-access";
  }
  if (pathname === "/ask/fixtures" || pathname.startsWith("/ask/fixtures/")) {
    return "operator-only";
  }
  if (
    pathname === "/" ||
    pathname === "/ask" ||
    pathname === "/ask/" ||
    pathname === "/api/ask" ||
    pathname === "/api/ask/follow-up" ||
    pathname === "/api/select"
  ) {
    return "reader-app";
  }
  return "operator-only";
}

function isRenderHealthCheck(
  pathname: string,
  method: string,
  headers: Headers,
): boolean {
  return (
    (method === "GET" || method === "HEAD") &&
    (pathname === "/access" || pathname === "/access/") &&
    (headers.get("user-agent")?.trim() ?? "").startsWith("Render/")
  );
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const access = classifyRoute(pathname, request.method);

  if (access === "operator-only" && !isLocalRequest(request.headers)) {
    return applySecurityHeaders(
      new NextResponse("Local access only", { status: 403 }),
    );
  }

  if (
    READ_ONLY_READER_PAGES.has(pathname) &&
    request.method !== "GET" &&
    request.method !== "HEAD"
  ) {
    return applySecurityHeaders(
      new NextResponse("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      }),
    );
  }

  if (access !== "operator-only") {
    const redirectTarget = buildCanonicalRedirectUrl(
      pathname,
      search,
      request.url,
      request.headers,
    );
    if (redirectTarget) {
      if (isRenderHealthCheck(pathname, request.method, request.headers)) {
        return applySecurityHeaders(new NextResponse(null, { status: 200 }));
      }
      const status =
        request.method === "GET" || request.method === "HEAD" ? 301 : 308;
      return applySecurityHeaders(
        NextResponse.redirect(redirectTarget, status),
      );
    }
  }

  if (access === "reader-app") {
    const pre = evaluatePreDbAccess(request.headers);
    if (pre.status === "service_paused") {
      if (pathname.startsWith("/api/")) {
        const { body, status } = readerAccessErrorJson("service_paused");
        return applySecurityHeaders(NextResponse.json(body, { status }));
      }
      return applySecurityHeaders(NextResponse.next());
    }
    if (pre.status === "unauthorized") {
      if (pathname.startsWith("/api/")) {
        const { body, status } = readerAccessErrorJson("unauthorized");
        return applySecurityHeaders(NextResponse.json(body, { status }));
      }
      const location = buildAccessRedirectUrl(
        pathname,
        search,
        request.url,
        request.headers,
      );
      return applySecurityHeaders(NextResponse.redirect(location, 302));
    }
  }

  const enableTurnstileCsp =
    READ_ONLY_READER_PAGES.has(pathname) && isTurnstileActive();
  return applySecurityHeaders(NextResponse.next(), { enableTurnstileCsp });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
