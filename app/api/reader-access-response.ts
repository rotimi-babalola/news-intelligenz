import { database } from "../../src/db";
import type { PrismaClient } from "../../src/generated/prisma/client";
import {
  authorizeReaderSession,
  type ReaderAccessDecision,
} from "../../src/reader/access";
import {
  evaluatePreDbAccess,
  isSameOriginRequest,
  readerAccessErrorJson,
  readerRateLimitErrorJson,
  type HeaderReader,
  type ReaderAccessErrorCode,
  type ReaderQuotaConsume,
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

// Runs authorization with a lazy Prisma factory so in-memory public throttles
// refuse bursts and concurrency floods without creating or tearing down a pool.
export async function withReaderAccess(
  headers: HeaderReader,
  options: {
    consume: ReaderQuotaConsume;
    getDatabase?: typeof database;
    authorize?: typeof authorizeReaderSession;
  },
  run: (prisma: PrismaClient) => Promise<Response>,
): Promise<Response> {
  const createDb = options.getDatabase ?? database;
  const authorize = options.authorize ?? authorizeReaderSession;
  let prisma: PrismaClient | undefined;
  const getPrisma = () => (prisma ??= createDb());
  let release: (() => void) | undefined;
  try {
    const session = await authorize(getPrisma, headers, {
      consume: options.consume,
    });
    const refusal = readerAccessRefusalResponse(session);
    if (refusal) return refusal;
    if (session.status === "allowed") release = session.release;
    return await run(getPrisma());
  } finally {
    release?.();
    await prisma?.$disconnect();
  }
}
