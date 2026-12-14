import type { ReaderAccessDecision } from "../../src/reader/access";
import {
  evaluatePreDbAccess,
  isSameOriginRequest,
  readerAccessErrorJson,
  type ReaderAccessErrorCode,
} from "../../src/reader/access-policy";

export function readerAccessErrorResponse(
  code: ReaderAccessErrorCode,
): Response {
  const { body, status } = readerAccessErrorJson(code);
  return Response.json(body, { status });
}

// Fast pre-DB request gate shared across reader JSON API routes.
export function preflightReaderApiRequest(request: Request): Response | null {
  if (!isSameOriginRequest(request)) {
    return readerAccessErrorResponse("forbidden");
  }
  const pre = evaluatePreDbAccess(request.headers);
  if (pre.status === "service_paused" || pre.status === "unauthorized") {
    return readerAccessErrorResponse(pre.status);
  }
  return null;
}

export function readerAccessRefusalResponse(
  decision: ReaderAccessDecision,
): Response | null {
  if (decision.status === "allowed") return null;
  return readerAccessErrorResponse(decision.status);
}
