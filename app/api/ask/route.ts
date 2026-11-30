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
import { selectProceedings } from "../../../src/dip/search/selection";
import { inferLanguage, groupedAnswer } from "../../../src/reader/index";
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

const proceedingSummary = (dossier: Dossier) => ({
  apiId: dossier.apiId,
  title: dossier.title,
  type: dossier.type,
  deliberationState: dossier.deliberationState,
  lastActivity: dossier.lastActivity,
});

export async function POST(request: Request) {
  if (!isLocalPageRequest(request))
    return failure("forbidden", "Local page request required.", 403);
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const tooMany = parsed.error.issues.some(
      (issue) => issue.path[0] === "proceedingApiIds",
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
      included = requested
        .flatMap((id) => {
          const dossier = dossiers.find((item) => item.apiId === id);
          return dossier ? [dossier] : [];
        })
        // Same order as a cold request: strongest evidence first, so the
        // answer does not depend on the URL's parameter order.
        .sort(
          (a, b) =>
            b.ranking.strongestEvidence - a.ranking.strongestEvidence ||
            a.apiId.localeCompare(b.apiId, "en", { numeric: true }),
        );
      if (included.length !== requested.length)
        return failure(
          "proceeding_not_found",
          `One of the selected proceedings was not among the top ${PROCEEDING_SELECTION_LIMIT} results for this question. Try a question closer to its title.`,
          404,
        );
    } else {
      const selection = selectProceedings(dossiers, language);
      if (selection.kind === "none") {
        if (!selection.dossiers.length) {
          // An orphan timeline matched, but no proceeding can be explained.
          if (dossiers.some((item) => item.parentMissing))
            return failure(
              "proceeding_missing",
              "The proceeding record for this timeline is missing; no explainer can be offered.",
              404,
            );
          return failure(
            "no_match",
            "No proceeding matched this question.",
            404,
          );
        }
        // Answerable records exist but none clears the floor: abstain with the
        // existing limitation copy rather than asking the reader to choose.
        included = [];
      } else included = selection.dossiers;
    }

    // One brief per included proceeding, generated in parallel and merged
    // without new prose: groupedAnswer only reuses claims each brief already
    // verified and cited.
    const sections = await Promise.all(
      included.map(async (dossier) => ({
        proceeding: proceedingSummary(dossier),
        brief: await generateProceedingBrief(client, {
          question,
          language,
          dossier,
        }),
      })),
    );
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
