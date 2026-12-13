import { z } from "zod";
import { database } from "../../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  PROCEEDING_SELECTION_LIMIT,
} from "../../../../src/dip/constants";
import { authorizeReaderSession } from "../../../../src/reader/access";
import {
  hasInviteCookieShape,
  isSameOriginRequest,
  requiresReaderInvite,
} from "../../../../src/reader/access-policy";
import {
  answerProceedings,
  selectForFollowUp,
} from "../../../../src/reader/ask";
import type { FollowUpApiErrorCode } from "../../../../src/reader/follow-up";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
} from "../../../../src/reader/selection";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]),
  // Up to PROCEEDING_SELECTION_LIMIT (20) rather than MULTI_PROCEEDING_LIMIT (3)
  // so follow-ups on a "Show all" (`a=1`) /ask page keep every shown proceeding
  // pinned. Deduplicated after cap check to bound request payload size.
  proceedingApiIds: z
    .array(z.string().max(20).regex(PROCEEDING_API_ID_PATTERN))
    .min(1)
    .max(PROCEEDING_SELECTION_LIMIT)
    .transform((ids) => [...new Set(ids)]),
  forcePinned: z.boolean().optional(),
});

type RouteErrorCode = FollowUpApiErrorCode | "unauthorized";

function failure(code: RouteErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request))
    return failure("forbidden", "Same-origin request required.", 403);
  if (
    requiresReaderInvite(request.headers) &&
    !hasInviteCookieShape(request.headers)
  )
    return failure("unauthorized", "An active invite is required.", 401);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return failure(
      "invalid_request",
      "Enter a question of up to 1,000 characters for the pinned proceeding.",
      400,
    );
  }

  const { question, language, proceedingApiIds, forcePinned } = parsed.data;
  let prisma: ReturnType<typeof database> | undefined;
  try {
    const client = database();
    prisma = client;
    const session = await authorizeReaderSession(client, request.headers);
    if (session.status === "unauthorized") {
      return failure("unauthorized", "An active invite is required.", 401);
    }
    const decision = await selectForFollowUp(client, {
      question,
      language,
      proceedingApiIds,
      forcePinned,
    });
    if (decision.kind === "error")
      return failure(
        decision.code,
        decision.message,
        askErrorHttpStatus(decision.code),
      );
    if (decision.kind === "switch")
      return Response.json({
        kind: "switch",
        candidate: decision.candidate,
      });

    const answer = await answerProceedings(client, {
      question,
      language,
      dossiers: decision.dossiers,
      matched: decision.matched,
    });
    return Response.json({
      kind: "answer",
      answer,
    });
  } catch (cause) {
    console.error("Follow-up route failed", cause);
    return failure("generation_failed", "Brief generation failed.", 500);
  } finally {
    await prisma?.$disconnect();
  }
}
