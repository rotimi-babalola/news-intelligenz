import { z } from "zod";
import { database } from "../../../src/db";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import { authorizeReaderSession } from "../../../src/reader/access";
import { selectForAnswer } from "../../../src/reader/ask";
import { inferLanguage } from "../../../src/reader/language";
import {
  askErrorHttpStatus,
  type AskErrorCode,
} from "../../../src/reader/selection";
import {
  readPreflightedReaderJson,
  withReaderAccess,
} from "../reader-access-response";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]).optional(),
});

type ErrorCode = "invalid_request" | AskErrorCode;

type SelectHandlerDeps = {
  database: typeof database;
  authorize: typeof authorizeReaderSession;
  selectForAnswer: typeof selectForAnswer;
};

const defaultDeps: SelectHandlerDeps = {
  database,
  authorize: authorizeReaderSession,
  selectForAnswer,
};

function failure(code: ErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

// The landing resolves the capped set and navigates to /ask with it, so an
// ambiguous question never blocks on a choice. Resolving zero proceedings is a
// success: /ask abstains with the limitation copy.
export async function handleSelectPost(
  request: Request,
  deps: SelectHandlerDeps = defaultDeps,
) {
  const body = await readPreflightedReaderJson(request);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.data);
  if (!parsed.success)
    return failure(
      "invalid_request",
      "Enter a question of up to 1,000 characters.",
      400,
    );

  const { question } = parsed.data;
  // The floor depends on the language the reader is answering in, so the
  // landing must resolve with the same language it sends to /ask or the pinned
  // set differs from the cold one.
  const language = inferLanguage(question, parsed.data.language);
  try {
    return await withReaderAccess(
      request.headers,
      {
        consume: "burst",
        lazySpend: true,
        getDatabase: deps.database,
        authorize: deps.authorize,
      },
      async (prisma, spendGuard) => {
        const selection = await deps.selectForAnswer(prisma, {
          question,
          language,
          beforeSpend: spendGuard?.check,
        });
        if (selection.kind === "error")
          return failure(
            selection.code,
            selection.message,
            askErrorHttpStatus(selection.code),
          );
        return Response.json({
          kind: "resolved",
          proceedingApiIds: selection.dossiers.map((dossier) => dossier.apiId),
        });
      },
    );
  } catch (cause) {
    return failure(
      "search_failed",
      cause instanceof Error ? cause.message : "Search failed.",
      500,
    );
  }
}
