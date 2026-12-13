import type { ReaderAccessDecision } from "../../src/reader/access";
import {
  hasInviteCookieShape,
  isSameOriginRequest,
  readAccessMode,
  requiresReaderInvite,
} from "../../src/reader/access-policy";

// Fast pre-DB request gate shared across reader JSON API routes.
export function preflightReaderApiRequest(request: Request): Response | null {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      {
        error: {
          code: "forbidden",
          message: "Same-origin request required.",
        },
      },
      { status: 403 },
    );
  }
  const mode = readAccessMode();
  if (mode === "disabled") {
    return Response.json(
      {
        error: {
          code: "service_paused",
          message: "Klarantwort is temporarily paused.",
        },
      },
      { status: 503 },
    );
  }
  if (
    requiresReaderInvite(request.headers, mode) &&
    !hasInviteCookieShape(request.headers)
  ) {
    return Response.json(
      {
        error: {
          code: "unauthorized",
          message: "An active invite is required.",
        },
      },
      { status: 401 },
    );
  }
  return null;
}

export function readerAccessRefusalResponse(
  decision: ReaderAccessDecision,
): Response | null {
  if (decision.status === "allowed") return null;
  if (decision.status === "service_paused") {
    return Response.json(
      {
        error: {
          code: "service_paused",
          message: "Klarantwort is temporarily paused.",
        },
      },
      { status: 503 },
    );
  }
  if (decision.status === "rate_limited") {
    return Response.json(
      {
        error: {
          code: "rate_limited",
          message: "The preview question limit has been reached for now.",
        },
      },
      { status: 429 },
    );
  }
  return Response.json(
    {
      error: {
        code: "unauthorized",
        message: "An active invite is required.",
      },
    },
    { status: 401 },
  );
}
