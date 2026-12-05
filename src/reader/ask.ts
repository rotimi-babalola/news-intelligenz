import type { PrismaClient } from "../generated/prisma/client";
import { PROCEEDING_SELECTION_LIMIT } from "../dip/constants";
import type { buildBrief } from "../dip/explain/brief";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { generateProceedingBrief } from "../dip/explain/index";
import { searchProceedingDossiers } from "../dip/search/dossiers";
import { RateLimitedError } from "../jobs/index";
import { isStepLabelTranslated, stepLabelText } from "./dip-labels";
import type { ReaderSectionInput } from "./grouped";
import { toReaderProceeding } from "./grouped";
import { sectionReason } from "./reason";
import { selectAnswer, type AskSelection } from "./selection";

type SelectionRequest = {
  question: string;
  language: BriefLanguage;
  // Omitted means the server resolves the capped set in reading order.
  proceedingApiIds?: string[];
  // Lifts the reading-length cap for the reader's "show all" request.
  all?: boolean;
};

// One search path for the /api/ask route and the cold /ask page, so a pasted
// link renders the answer an in-page search would.
export async function selectForAnswer(
  client: PrismaClient,
  { question, language, proceedingApiIds, all }: SelectionRequest,
): Promise<AskSelection> {
  let dossiers: Awaited<ReturnType<typeof searchProceedingDossiers>>;
  try {
    dossiers = await searchProceedingDossiers(
      client,
      question,
      PROCEEDING_SELECTION_LIMIT,
    );
  } catch (cause) {
    console.error("Proceeding search failed", cause);
    return {
      kind: "error",
      code: "search_failed",
      message: "The question search is unavailable right now. Try again.",
    };
  }
  return selectAnswer(dossiers, { language, proceedingApiIds, all });
}

type GeneratedSection =
  | { dossier: Dossier; brief: ReturnType<typeof buildBrief> }
  | {
      dossier: Dossier;
      brief: null;
      failure: "generation_failed" | "provider_busy";
    };

// "Show all" can match every dossier in the search window. Briefs are paid
// provider calls, so run a few at a time instead of opening one call per
// match; results keep the input order.
export async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index] as T);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

const BRIEF_CONCURRENCY = 3;

// One brief per included proceeding. A failed brief is carried as a section
// with no brief so the page can say why instead of silently shrinking the set.
export async function generateSections(
  client: PrismaClient,
  {
    question,
    language,
    dossiers,
  }: { question: string; language: BriefLanguage; dossiers: Dossier[] },
): Promise<GeneratedSection[]> {
  return mapConcurrent(dossiers, BRIEF_CONCURRENCY, async (dossier) => {
    try {
      return {
        dossier,
        brief: await generateProceedingBrief(client, {
          question,
          language,
          dossier,
        }),
      };
    } catch (cause) {
      const failure =
        cause instanceof RateLimitedError
          ? ("provider_busy" as const)
          : ("generation_failed" as const);
      console.error(`Brief generation failed for ${dossier.apiId}`, cause);
      return { dossier, brief: null, failure };
    }
  });
}

export function toSectionInputs(
  sections: GeneratedSection[],
  language: BriefLanguage,
): ReaderSectionInput[] {
  return sections.map((section) => {
    const proceeding = toReaderProceeding(section.dossier, language);
    if (!section.brief) return { proceeding, reason: section.failure };
    const { dossier, brief } = section;
    return {
      proceeding,
      brief,
      stepLabels: Object.fromEntries(
        dossier.steps.map((step) => {
          const label = step.label || step.title;
          return [
            step.apiId,
            {
              text: stepLabelText(label, language) ?? "",
              translated: isStepLabelTranslated(label, language),
            },
          ];
        }),
      ),
      reason: sectionReason({
        confidence: brief.answerConfidence,
        claimCount: Object.values(brief.claims).reduce(
          (sum, claims) => sum + claims.length,
          0,
        ),
        missing: brief.missing.length,
        hasDocumentReference: dossier.hasDocumentReference,
        hasPageEvidence: dossier.hasPageEvidence,
        stageClaimCount: brief.claims.stage.length,
        deliberationState: dossier.deliberationState,
      }),
    };
  });
}
