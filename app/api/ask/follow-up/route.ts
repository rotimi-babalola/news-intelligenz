import { z } from "zod";
import { database } from "../../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  PROCEEDING_SELECTION_LIMIT,
} from "../../../../src/dip/constants";
import {
  answerProceedings,
  selectForFollowUp,
} from "../../../../src/reader/ask";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
  type AskErrorCode,
} from "../../../../src/reader/selection";
import { isLocalPageRequest } from "../../local-page";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]),
  proceedingApiIds: z
    .array(z.string().max(20).regex(PROCEEDING_API_ID_PATTERN))
    .min(1)
    .max(PROCEEDING_SELECTION_LIMIT),
  forcePinned: z.boolean().optional(),
});

type ErrorCode =
  "forbidden" | "invalid_request" | "generation_failed" | AskErrorCode;

function failure(code: ErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  if (!isLocalPageRequest(request))
    return failure("forbidden", "Local page request required.", 403);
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
    return failure(
      "generation_failed",
      cause instanceof Error ? cause.message : "Brief generation failed.",
      500,
    );
  } finally {
    await prisma?.$disconnect();
  }
}
