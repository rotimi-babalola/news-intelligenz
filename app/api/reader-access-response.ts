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
import {
  enforcePublicBotVerification,
  type TurnstileVerifier,
} from "../../src/reader/bot-verification";
import { readBoundedJsonBody } from "../../src/reader/request-body";
import {
  ReaderSpendRefusedError,
  type ReaderSpendGuards,
} from "../../src/reader/spend-guard";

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

export function withSetCookie(
  response: Response,
  setCookie: string | undefined,
): Response {
  if (!setCookie) return response;
  const headers = new Headers(response.headers);
  headers.append("set-cookie", setCookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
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

// Runs bot verification (when configured), authorization with a lazy Prisma
// factory, and attaches any newly minted verification cookie to every returned
// response (including 429 refusals and onError 500s) so a consumed Turnstile
// token is never discarded.
export async function withReaderAccess(
  headers: HeaderReader,
  options: {
    consume: ReaderQuotaConsume;
    lazySpend?: boolean;
    getDatabase?: typeof database;
    authorize?: typeof authorizeReaderSession;
    botVerification?: {
      request: { url: string; headers: HeaderReader };
      turnstileToken?: string;
      verifier?: TurnstileVerifier;
    };
    onError?: (cause: unknown) => Response;
  },
  run: (
    prisma: PrismaClient,
    spendGuard?: ReaderSpendGuards,
  ) => Promise<Response>,
): Promise<Response> {
  let setCookie: string | undefined;
  if (options.botVerification) {
    const verification = await enforcePublicBotVerification(
      options.botVerification.request,
      {
        turnstileToken: options.botVerification.turnstileToken,
        verifier: options.botVerification.verifier,
      },
    );
    if (!verification.ok) return verification.response;
    setCookie = verification.setCookie;
  }

  const createDb = options.getDatabase ?? database;
  const authorize = options.authorize ?? authorizeReaderSession;
  let prisma: PrismaClient | undefined;
  const getPrisma = () => (prisma ??= createDb());
  let release: (() => void) | undefined;
  try {
    const session = await authorize(getPrisma, headers, {
      consume: options.consume,
      lazySpend: options.lazySpend,
    });
    const refusal = readerAccessRefusalResponse(session);
    if (refusal) return withSetCookie(refusal, setCookie);
    if (session.status === "allowed") release = session.release;
    const spendGuard =
      session.status === "allowed" ? session.spendGuard : undefined;
    const response = await run(getPrisma(), spendGuard);
    return withSetCookie(response, setCookie);
  } catch (cause) {
    if (cause instanceof ReaderSpendRefusedError) {
      return withSetCookie(
        readerAccessRefusalResponse(cause.decision)!,
        setCookie,
      );
    }
    if (options.onError) {
      return withSetCookie(options.onError(cause), setCookie);
    }
    throw cause;
  } finally {
    release?.();
    await prisma?.$disconnect();
  }
}
