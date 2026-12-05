import { z } from "zod";
import { database } from "../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
} from "../../../src/dip/constants";
import { groupedAnswer } from "../../../src/reader/grouped";
import {
  generateSections,
  selectForAnswer,
  toSectionInputs,
} from "../../../src/reader/ask";
import { inferLanguage } from "../../../src/reader/language";
import { isLocalPageRequest } from "../local-page";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]).optional(),
  // Omitted means the server resolves the capped set. Repeated `p` parameters
  // on /ask resolve to this array.
  proceedingApiIds: z
    .array(z.string().max(20).regex(/^\d+$/))
    .max(MULTI_PROCEEDING_LIMIT)
    .optional(),
});

type ErrorCode =
  | "forbidden"
  | "invalid_request"
  | "no_match"
  | "proceeding_missing"
  | "proceeding_not_found"
  | "search_failed"
  | "generation_failed";

function failure(code: ErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  if (!isLocalPageRequest(request))
    return failure("forbidden", "Local page request required.", 403);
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
    const selection = await selectForAnswer(client, {
      question,
      language,
      proceedingApiIds: parsed.data.proceedingApiIds,
    });
    if (selection.kind === "error")
      return failure(
        selection.code,
        selection.message,
        selection.code === "search_failed" ? 503 : 404,
      );

    const sections = await generateSections(client, {
      question,
      language,
      dossiers: selection.dossiers,
    });
    return Response.json({
      kind: "answer",
      answer: groupedAnswer(
        language,
        toSectionInputs(sections, language),
        selection.matched,
      ),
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
