import { z } from "zod";
import { database } from "../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_SELECTION_LIMIT,
} from "../../../src/dip/constants";
import { generateProceedingBrief } from "../../../src/dip/explain/index";
import type { Dossier } from "../../../src/dip/explain/types";
import { searchProceedingDossiers } from "../../../src/dip/search/dossiers";
import {
  requestedProceedings,
  selectProceedings,
} from "../../../src/dip/search/selection";
import {
  groupedAnswer,
  inferLanguage,
  toReaderProceeding,
} from "../../../src/reader/index";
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
  const requested = [...new Set(parsed.data.proceedingApiIds ?? [])];
  let prisma: ReturnType<typeof database> | undefined;
  try {
    const client = database();
    prisma = client;
    const dossiers = await searchProceedingDossiers(
      prisma,
      question,
      PROCEEDING_SELECTION_LIMIT,
    );

    let included: Dossier[];
    if (requested.length) {
      // shortcut: a pinned proceeding must still rank in this search; a
      // follow-up phrased far from the record gets proceeding_not_found.
      // Retrieve within the pinned proceeding when the reader thread needs the
      // pin to survive any follow-up.
      const pinned = requestedProceedings(dossiers, requested);
      if (!pinned)
        return failure(
          "proceeding_not_found",
          `One of the selected proceedings was not among the top ${PROCEEDING_SELECTION_LIMIT} results for this question. Try a question closer to its title.`,
          404,
        );
      included = pinned;
    } else {
      const selection = selectProceedings(dossiers, language);
      if (selection.kind === "parent_missing")
        return failure(
          "proceeding_missing",
          "The proceeding record for this timeline is missing; no explainer can be offered.",
          404,
        );
      if (selection.kind === "no_match")
        return failure("no_match", "No proceeding matched this question.", 404);
      // `below_floor` abstains with the existing limitation copy rather than
      // asking the reader to choose.
      included = selection.kind === "selected" ? selection.dossiers : [];
    }

    // One brief per included proceeding, generated in parallel. A failed
    // section is dropped so the others still answer; the request fails only
    // when every included section fails.
    const generated = await Promise.allSettled(
      included.map(async (dossier) => ({
        proceeding: toReaderProceeding(dossier),
        brief: await generateProceedingBrief(client, {
          question,
          language,
          dossier,
        }),
      })),
    );
    const sections = generated.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    if (included.length && !sections.length) {
      const failed = generated.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      throw failed?.reason ?? new Error("Brief generation failed.");
    }
    return Response.json({
      kind: "answer",
      answer: groupedAnswer(language, sections),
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
