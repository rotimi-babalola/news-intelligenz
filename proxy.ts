import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const LOCAL_HOST = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/;
const PUBLIC_READER_SOURCE_PATH =
  /^\/source\/(?:step|proceeding|document)\/\d+\/?$/;

type RouteAccess = "public-reader-source" | "reader-app" | "operator-only";

// Explicit access separation decided with #134 and #151:
// - Cited source views are read-only public reader routes (no sign-in or admin
//   session required, zero model spend).
// - Model-spending reader routes stay behind the local gate until #134 adds
//   reader accounts and per-account abuse limits.
// - Operator/admin routes stay strictly local/private and never share reader rules.
export function classifyRoute(pathname: string, method: string): RouteAccess {
  if (
    (method === "GET" || method === "HEAD") &&
    PUBLIC_READER_SOURCE_PATH.test(pathname)
  ) {
    return "public-reader-source";
  }
  if (
    pathname === "/" ||
    pathname === "/ask" ||
    pathname.startsWith("/ask/") ||
    pathname === "/api/ask" ||
    pathname.startsWith("/api/ask/") ||
    pathname === "/api/select"
  ) {
    return "reader-app";
  }
  return "operator-only";
}

export function proxy(request: NextRequest) {
  const access = classifyRoute(request.nextUrl.pathname, request.method);
  const host = request.headers.get("host") ?? "";
  if (access !== "public-reader-source" && host && !LOCAL_HOST.test(host)) {
    return new NextResponse("Local access only", { status: 403 });
  }
  const response = NextResponse.next();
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
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
