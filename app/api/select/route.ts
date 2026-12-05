import { z } from "zod";
import { database } from "../../../src/db";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import { toReaderProceeding } from "../../../src/reader/grouped";
import { inferLanguage } from "../../../src/reader/language";
import { selectForAnswer } from "../../../src/reader/ask";
import type { AskErrorCode } from "../../../src/reader/selection";
import { isLocalPageRequest } from "../local-page";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]).optional(),
});

type ErrorCode = "forbidden" | "invalid_request" | AskErrorCode;

function failure(code: ErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

// The landing resolves the capped set and navigates to /ask with it, so an
// ambiguous question never blocks on a choice. Resolving zero proceedings is a
// success: /ask abstains with the limitation copy.
export async function POST(request: Request) {
  if (!isLocalPageRequest(request))
    return failure("forbidden", "Local page request required.", 403);
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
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
  let prisma: ReturnType<typeof database> | undefined;
  try {
    prisma = database();
    const selection = await selectForAnswer(prisma, { question, language });
    if (selection.kind === "error")
      return failure(
        selection.code,
        selection.message,
        selection.code === "search_failed" ? 503 : 404,
      );
    return Response.json({
      kind: "resolved",
      proceedings: selection.dossiers.map((dossier) =>
        toReaderProceeding(dossier, language),
      ),
    });
  } catch (cause) {
    return failure(
      "search_failed",
      cause instanceof Error ? cause.message : "Search failed.",
      500,
    );
  } finally {
    await prisma?.$disconnect();
  }
}
