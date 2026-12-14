import { z } from "zod";
import { database } from "../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
} from "../../../src/dip/constants";
import { authorizeReaderSession } from "../../../src/reader/access";
import {
  hasInviteCookieShape,
  isSameOriginRequest,
  requiresReaderInvite,
} from "../../../src/reader/access-policy";
import { answerProceedings, selectForAnswer } from "../../../src/reader/ask";
import { inferLanguage } from "../../../src/reader/language";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
  type AskErrorCode,
} from "../../../src/reader/selection";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]).optional(),
  // Omitted means the server resolves the capped set. Repeated `p` parameters
  // on /ask resolve to this array.
  proceedingApiIds: z
    .array(z.string().max(20).regex(PROCEEDING_API_ID_PATTERN))
    .max(MULTI_PROCEEDING_LIMIT)
    .optional(),
});

type ErrorCode =
  | "forbidden"
  | "unauthorized"
  | "invalid_request"
  | "generation_failed"
  | AskErrorCode;

function failure(code: ErrorCode, message: string, status: number) {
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
    const tooMany = parsed.error.issues.some(
      (issue) =>
        issue.path[0] === "proceedingApiIds" && issue.code === "too_big",
    );
    return failure(
      "invalid_request",
      tooMany
        ? `Choose at most ${MULTI_PROCEEDING_LIMIT} proceedings.`
        : "Enter a question of up to 1,000 characters.",
      400,
    );
  }

  const { question } = parsed.data;
  const language = inferLanguage(question, parsed.data.language);
  let prisma: ReturnType<typeof database> | undefined;
  try {
    const client = database();
    prisma = client;
    const session = await authorizeReaderSession(client, request.headers);
    if (session.status === "unauthorized") {
      return failure("unauthorized", "An active invite is required.", 401);
    }
    const selection = await selectForAnswer(client, {
      question,
      language,
      proceedingApiIds: parsed.data.proceedingApiIds,
    });
    if (selection.kind === "error")
      return failure(
        selection.code,
        selection.message,
        askErrorHttpStatus(selection.code),
      );

    const answer = await answerProceedings(client, {
      question,
      language,
      dossiers: selection.dossiers,
      matched: selection.matched,
    });
    return Response.json({
      kind: "answer",
      answer,
    });
  } catch (cause) {
    return failure(
      "generation_failed",
      cause instanceof Error ? cause.message : "Brief generation failed.",
      500,
    );
  } finally {
    await prisma?.$disconnect();
  }
}
