import type { ReaderAccessDecision } from "../../src/reader/access";
import {
  evaluatePreDbAccess,
  isSameOriginRequest,
  readerAccessErrorJson,
  readerRateLimitErrorJson,
  type ReaderAccessErrorCode,
} from "../../src/reader/access-policy";
import { readBoundedJsonBody } from "../../src/reader/request-body";

export function readerAccessErrorResponse(
  code: ReaderAccessErrorCode,
): Response {
  const { body, status } = readerAccessErrorJson(code);
  return Response.json(body, { status });
}

// Fast pre-DB request gate shared across reader JSON API routes.
function preflightReaderApiRequest(request: Request): Response | null {
  if (!isSameOriginRequest(request)) {
    return readerAccessErrorResponse("forbidden");
  }
  const pre = evaluatePreDbAccess(request.headers);
  if (pre.status === "service_paused" || pre.status === "unauthorized") {
    return readerAccessErrorResponse(pre.status);
  }
  return null;
}

export function payloadTooLargeResponse(): Response {
  return Response.json(
    {
      error: {
        code: "invalid_request",
        message: "Request body is too large.",
      },
    },
    { status: 413 },
  );
}

export async function readPreflightedReaderJson(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  const preflight = preflightReaderApiRequest(request);
  if (preflight) return { ok: false, response: preflight };

  const body = await readBoundedJsonBody(request);
  if (!body.ok && body.reason === "too_large") {
    return { ok: false, response: payloadTooLargeResponse() };
  }
  return { ok: true, data: body.ok ? body.data : null };
}

export function readerAccessRefusalResponse(
  decision: ReaderAccessDecision,
): Response | null {
  if (decision.status === "allowed") return null;
  if (decision.status === "rate_limited") {
    const { body, status } = readerRateLimitErrorJson(decision.reason);
    const headers =
      decision.retryAfterSeconds !== undefined
        ? { "Retry-After": String(decision.retryAfterSeconds) }
        : undefined;
    return Response.json(body, { status, ...(headers ? { headers } : {}) });
  }
  return readerAccessErrorResponse(decision.status);
}
