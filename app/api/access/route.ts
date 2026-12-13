import { z } from "zod";
import { database } from "../../../src/db";
import { verifyReaderInviteCode } from "../../../src/reader/access";
import {
  clearFailedUnlock,
  isUnlockThrottled,
  recordFailedUnlock,
  unlockClientKey,
} from "../../../src/reader/access-throttle";
import {
  buildClearInviteCookieHeader,
  buildInviteCookieHeader,
  isSameOriginRequest,
  isSecureRequest,
  sanitizeAccessNext,
} from "../../../src/reader/access-policy";

const jsonBodySchema = z.object({
  code: z.string().trim().min(1).max(200),
  next: z.string().max(2000).optional(),
});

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

function rateLimitedUnlockResponse(jsonMode: boolean, next: string) {
  return jsonMode
    ? Response.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many attempts. Try again in a minute.",
          },
        },
        { status: 429 },
      )
    : redirectToAccess(next, "rate_limited");
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request, { allowFormContentType: true })) {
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

  const secure = isSecureRequest(request.url, request.headers);
  const jsonMode = isJsonRequest(request);

  let rawCode = "";
  let rawNext: string | undefined;
  let intent: string | undefined;

  if (jsonMode) {
    const parsed = jsonBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return Response.json(
        {
          error: {
            code: "invalid_invite",
            message: "Enter a valid invite code.",
          },
        },
        { status: 400 },
      );
    }
    rawCode = parsed.data.code;
    rawNext = parsed.data.next;
  } else {
    const formData = await request.formData().catch(() => null);
    if (!formData) {
      return redirectToAccess("/", "invalid");
    }
    const intentValue = formData.get("intent");
    intent = typeof intentValue === "string" ? intentValue : undefined;
    const codeValue = formData.get("code");
    const nextValue = formData.get("next");
    rawCode = typeof codeValue === "string" ? codeValue.trim() : "";
    rawNext = typeof nextValue === "string" ? nextValue : undefined;
  }

  if (intent === "signout") {
    return redirectToAccess(
      "/",
      undefined,
      buildClearInviteCookieHeader(secure),
    );
  }

  const next = sanitizeAccessNext(rawNext);
  const clientKey = unlockClientKey(request.headers);
  if (isUnlockThrottled(clientKey)) {
    return rateLimitedUnlockResponse(jsonMode, next);
  }

  if (!rawCode) {
    recordFailedUnlock(clientKey);
    return jsonMode
      ? Response.json(
          {
            error: {
              code: "invalid_invite",
              message: "Enter a valid invite code.",
            },
          },
          { status: 401 },
        )
      : redirectToAccess(next, "invalid");
  }

  let prisma: ReturnType<typeof database> | undefined;
  try {
    prisma = database();
    const verified = await verifyReaderInviteCode(prisma, rawCode);
    if (!verified.valid) {
      const throttled = recordFailedUnlock(clientKey);
      if (throttled) {
        return rateLimitedUnlockResponse(jsonMode, next);
      }
      return jsonMode
        ? Response.json(
            {
              error: {
                code: "invalid_invite",
                message: "That invite code is not valid.",
              },
            },
            { status: 401 },
          )
        : redirectToAccess(next, "invalid");
    }

    clearFailedUnlock(clientKey);

    const cookie = buildInviteCookieHeader(verified.token, secure);
    if (jsonMode) {
      return Response.json(
        { kind: "authorized", next },
        { status: 200, headers: { "set-cookie": cookie } },
      );
    }
    return new Response(null, {
      status: 303,
      headers: {
        location: next,
        "set-cookie": cookie,
      },
    });
  } catch (cause) {
    console.error("Reader access verification failed", cause);
    return jsonMode
      ? Response.json(
          {
            error: {
              code: "access_unavailable",
              message: "Invite verification is unavailable right now.",
            },
          },
          { status: 500 },
        )
      : redirectToAccess(next, "unavailable");
  } finally {
    await prisma?.$disconnect();
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request, { allowFormContentType: true })) {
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
  const cookie = buildClearInviteCookieHeader(
    isSecureRequest(request.url, request.headers),
  );
  return Response.json(
    { kind: "signed_out" },
    { status: 200, headers: { "set-cookie": cookie } },
  );
}
