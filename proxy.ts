import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildAccessRedirectUrl,
  hasInviteCookieShape,
  isLocalRequest,
  readAccessMode,
  requiresReaderInvite,
} from "./src/reader/access-policy";

const PUBLIC_READER_SOURCE_PATH =
  /^\/source\/(?:step|proceeding|document)\/\d+\/?$/;
const READ_ONLY_READER_PAGES = new Set(["/", "/ask", "/ask/"]);

type RouteAccess =
  "public-reader-source" | "reader-access" | "reader-app" | "operator-only";

function applySecurityHeaders(response: NextResponse): NextResponse {
  // Next.js needs its own inline bootstrap scripts and, in dev, eval + the HMR socket.
  const scriptSrc =
    process.env.NODE_ENV === "production"
      ? "script-src 'self' 'unsafe-inline'"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      scriptSrc,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data:",
      "connect-src 'self' ws: wss:",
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
//   localhost (or whenever READER_ACCESS_MODE=invite); authoritative DB checks
//   run inside the route/page handlers.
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
    ((method === "POST" || method === "DELETE") && pathname === "/api/access")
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

  const mode = readAccessMode();

  if (access === "reader-app" && mode === "disabled") {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: {
              code: "service_paused",
              message: "Klarantwort is temporarily paused.",
            },
          },
          { status: 503 },
        ),
      );
    }
    return applySecurityHeaders(NextResponse.next());
  }

  if (
    access === "reader-app" &&
    requiresReaderInvite(request.headers, mode) &&
    !hasInviteCookieShape(request.headers)
  ) {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: {
              code: "unauthorized",
              message: "An active invite is required.",
            },
          },
          { status: 401 },
        ),
      );
    }
    const location = buildAccessRedirectUrl(
      pathname,
      search,
      request.url,
      request.headers,
    );
    return applySecurityHeaders(NextResponse.redirect(location, 302));
  }

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
