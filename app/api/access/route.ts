import { z } from "zod";
import { database } from "../../../src/db";
import { verifyReaderInviteCode } from "../../../src/reader/invites";
import {
  buildClearInviteCookieHeader,
  buildInviteCookieHeader,
  isSameOriginRequest,
  isSecureRequest,
  isValidInviteTokenFormat,
  readAccessMode,
  sanitizeAccessNext,
} from "../../../src/reader/access-policy";
import {
  clearFailedUnlock,
  isUnlockThrottled,
  recordFailedUnlock,
} from "../../../src/reader/access-throttle";
import { extractClientKey } from "../../../src/reader/client-identity";
import {
  readBoundedFormData,
  readBoundedJsonBody,
} from "../../../src/reader/request-body";
import {
  payloadTooLargeResponse,
  readerAccessErrorResponse,
} from "../reader-access-response";

const jsonBodySchema = z.object({
  code: z.string().max(200).optional(),
  next: z.string().max(2000).optional(),
});

type UnlockFailureKind =
  "invalid" | "rate_limited" | "service_paused" | "unavailable";

type ParsedAccessIntent =
  { kind: "signout" } | { kind: "unlock"; code: string; next: string };

function isJsonRequest(request: Request): boolean {
  return (
    request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json") ?? false
  );
}

function redirectToAccess(next: string, error?: string, clearCookie?: string) {
  const params = new URLSearchParams();
  if (error) params.set("error", error);
  if (next !== "/") params.set("next", next);
  const query = params.toString();
  const headers = new Headers({
    location: query ? `/access?${query}` : "/access",
  });
  if (clearCookie) headers.set("set-cookie", clearCookie);
  return new Response(null, { status: 303, headers });
}

function respondUnlockFailure(
  jsonMode: boolean,
  kind: UnlockFailureKind,
  next: string,
): Response {
  if (!jsonMode) {
    // When paused, /access renders the calm paused notice directly from mode.
    return redirectToAccess(next, kind === "service_paused" ? undefined : kind);
  }
  switch (kind) {
    case "service_paused":
      return readerAccessErrorResponse("service_paused");
    case "rate_limited":
      return Response.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many attempts. Try again in a minute.",
          },
        },
        { status: 429 },
      );
    case "unavailable":
      return Response.json(
        {
          error: {
            code: "access_unavailable",
            message: "Invite verification is unavailable right now.",
          },
        },
        { status: 500 },
      );
    case "invalid":
      return Response.json(
        {
          error: {
            code: "invalid_invite",
            message: "That invite code is not valid.",
          },
        },
        { status: 401 },
      );
  }
}

function respondAuthorized(
  jsonMode: boolean,
  next: string,
  cookie: string,
): Response {
  if (jsonMode) {
    return Response.json(
      { kind: "authorized", next },
      { status: 200, headers: { "set-cookie": cookie } },
    );
  }
  return new Response(null, {
    status: 303,
    headers: { location: next, "set-cookie": cookie },
  });
}

type ParseAccessIntentResult =
  | { ok: true; intent: ParsedAccessIntent }
  | { ok: false; reason: "too_large" | "invalid" };

async function parseAccessIntent(
  request: Request,
  jsonMode: boolean,
): Promise<ParseAccessIntentResult> {
  if (jsonMode) {
    const body = await readBoundedJsonBody(request);
    if (!body.ok && body.reason === "too_large") {
      return { ok: false, reason: "too_large" };
    }
    const parsed = jsonBodySchema.safeParse(body.ok ? body.data : null);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    return {
      ok: true,
      intent: {
        kind: "unlock",
        code: parsed.data.code?.trim() ?? "",
        next: sanitizeAccessNext(parsed.data.next),
      },
    };
  }

  const form = await readBoundedFormData(request);
  if (!form.ok) {
    return {
      ok: false,
      reason: form.reason === "too_large" ? "too_large" : "invalid",
    };
  }
  if (form.data.get("intent") === "signout") {
    return { ok: true, intent: { kind: "signout" } };
  }
  const codeValue = form.data.get("code");
  const nextValue = form.data.get("next");
  return {
    ok: true,
    intent: {
      kind: "unlock",
      code: typeof codeValue === "string" ? codeValue.trim() : "",
      next: sanitizeAccessNext(
        typeof nextValue === "string" ? nextValue : undefined,
      ),
    },
  };
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request, { allowFormContentType: true })) {
    return readerAccessErrorResponse("forbidden");
  }

  const secure = isSecureRequest(request.url, request.headers);
  const jsonMode = isJsonRequest(request);
  if (jsonMode && readAccessMode() === "disabled") {
    return respondUnlockFailure(true, "service_paused", "/");
  }

  const parsedResult = await parseAccessIntent(request, jsonMode);
  if (!parsedResult.ok && parsedResult.reason === "too_large") {
    return payloadTooLargeResponse();
  }
  const parsed = parsedResult.ok ? parsedResult.intent : null;

  if (parsed?.kind === "signout") {
    return redirectToAccess(
      "/",
      undefined,
      buildClearInviteCookieHeader(secure),
    );
  }

  const next = parsed?.next ?? "/";
  if (readAccessMode() === "disabled") {
    return respondUnlockFailure(jsonMode, "service_paused", next);
  }

  const clientKey = extractClientKey(request.headers);
  const code = parsed?.code ?? "";
  const validFormat = isValidInviteTokenFormat(code);
  if (isUnlockThrottled(clientKey, { checkGlobal: validFormat })) {
    return respondUnlockFailure(jsonMode, "rate_limited", next);
  }

  if (!validFormat) {
    const throttled = recordFailedUnlock(clientKey, { dbChecked: false });
    return respondUnlockFailure(
      jsonMode,
      throttled ? "rate_limited" : "invalid",
      next,
    );
  }

  let prisma: ReturnType<typeof database> | undefined;
  try {
    prisma = database();
    const verified = await verifyReaderInviteCode(prisma, code);
    if (!verified.valid) {
      const throttled = recordFailedUnlock(clientKey, { dbChecked: true });
      return respondUnlockFailure(
        jsonMode,
        throttled ? "rate_limited" : "invalid",
        next,
      );
    }

    clearFailedUnlock(clientKey);
    return respondAuthorized(
      jsonMode,
      next,
      buildInviteCookieHeader(verified.token, secure),
    );
  } catch (cause) {
    console.error("Reader access verification failed", cause);
    return respondUnlockFailure(jsonMode, "unavailable", next);
  } finally {
    await prisma?.$disconnect();
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) {
    return readerAccessErrorResponse("forbidden");
  }
  const cookie = buildClearInviteCookieHeader(
    isSecureRequest(request.url, request.headers),
  );
  return Response.json(
    { kind: "signed_out" },
    { status: 200, headers: { "set-cookie": cookie } },
  );
}
