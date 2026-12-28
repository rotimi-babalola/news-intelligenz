import { z } from "zod";
import { database } from "../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
} from "../../../src/dip/constants";
import { authorizeReaderSession } from "../../../src/reader/access";
import { answerProceedings, selectForAnswer } from "../../../src/reader/ask";
import { inferLanguage } from "../../../src/reader/language";
import { readBoundedJsonBody } from "../../../src/reader/request-body";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
  type AskErrorCode,
} from "../../../src/reader/selection";
import {
  payloadTooLargeResponse,
  preflightReaderApiRequest,
  readerAccessRefusalResponse,
} from "../reader-access-response";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]).optional(),
  mode: z.enum(["simple", "detailed"]).optional(),
  // Omitted means the server resolves the capped set. Repeated `p` parameters
  // on /ask resolve to this array.
  proceedingApiIds: z
    .array(z.string().max(20).regex(PROCEEDING_API_ID_PATTERN))
    .max(MULTI_PROCEEDING_LIMIT)
    .optional(),
});

type ErrorCode = "invalid_request" | "generation_failed" | AskErrorCode;

type AskHandlerDeps = {
  database: typeof database;
  authorize: typeof authorizeReaderSession;
  selectForAnswer: typeof selectForAnswer;
  answerProceedings: typeof answerProceedings;
};

const defaultDeps: AskHandlerDeps = {
  database,
  authorize: authorizeReaderSession,
  selectForAnswer,
  answerProceedings,
};

function failure(code: ErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function handleAskPost(
  request: Request,
  deps: AskHandlerDeps = defaultDeps,
) {
  const preflight = preflightReaderApiRequest(request);
  if (preflight) return preflight;

  const body = await readBoundedJsonBody(request);
  if (!body.ok && body.reason === "too_large") return payloadTooLargeResponse();
  const parsed = bodySchema.safeParse(body.ok ? body.data : null);
  if (!parsed.success) {
    const tooMany = parsed.error.issues.some(
      (issue) =>
        issue.path[0] === "proceedingApiIds" && issue.code === "too_big",
    );
    const invalidMode = parsed.error.issues.some(
      (issue) => issue.path[0] === "mode",
    );
    return failure(
      "invalid_request",
      tooMany
        ? `Choose at most ${MULTI_PROCEEDING_LIMIT} proceedings.`
        : invalidMode
          ? "Mode must be 'simple' or 'detailed'."
          : "Enter a question of up to 1,000 characters.",
      400,
    );
  }

  const { question } = parsed.data;
  const language = inferLanguage(question, parsed.data.language);
  let prisma: ReturnType<typeof database> | undefined;
  try {
    const client = deps.database();
    prisma = client;
    const session = await deps.authorize(client, request.headers, {
      consume: "question",
    });
    const refusal = readerAccessRefusalResponse(session);
    if (refusal) return refusal;

    const selection = await deps.selectForAnswer(client, {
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

    const answer = await deps.answerProceedings(client, {
      question,
      language,
      dossiers: selection.dossiers,
      matched: selection.matched,
      summaryMode: parsed.data.mode ?? "detailed",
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
