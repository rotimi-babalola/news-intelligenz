import type { PrismaClient } from "../generated/prisma/client";
import { PROCEEDING_SELECTION_LIMIT } from "../dip/constants";
import type { buildBrief } from "../dip/explain/brief";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { generateProceedingBrief } from "../dip/explain/index";
import { searchProceedingDossiers } from "../dip/search/dossiers";
import { RateLimitedError } from "../jobs/index";
import {
  groupedAnswer,
  toSectionInput,
  type GeneratedSection,
  type ReaderGroupedAnswer,
} from "./grouped";
import { selectAnswer, type AskSelection } from "./selection";

type SelectionRequest = {
  question: string;
  language: BriefLanguage;
  // Omitted means the server resolves the capped set in reading order.
  proceedingApiIds?: string[];
  // Lifts the reading-length cap for the reader's "show all" request.
  all?: boolean;
};

type SearchDossiers = (query: string, limit: number) => Promise<Dossier[]>;

// One search path for the /api/ask route and the cold /ask page, so a pasted
// link renders the answer an in-page search would.
export async function selectForAnswer(
  client: PrismaClient,
  { question, language, proceedingApiIds, all }: SelectionRequest,
  searchDossiers: SearchDossiers = (query, limit) =>
    searchProceedingDossiers(client, query, limit),
): Promise<AskSelection> {
  let dossiers: Dossier[];
  try {
    dossiers = await searchDossiers(question, PROCEEDING_SELECTION_LIMIT);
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

type BriefRequest = {
  question: string;
  language: BriefLanguage;
  dossier: Dossier;
};

type GenerateBrief = (
  request: BriefRequest,
) => Promise<ReturnType<typeof buildBrief>>;

// "Show all" can match every dossier in the search window. Briefs are paid
// provider calls, so run a few at a time instead of opening one call per
// match; results keep the input order.
async function mapConcurrent<T, R>(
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

// Generate one brief per included proceeding and assemble the grouped reader
// answer. A failed brief stays as a section with its failure reason instead of
// silently shrinking the set.
export async function answerProceedings(
  client: PrismaClient,
  {
    question,
    language,
    dossiers,
    matched,
  }: {
    question: string;
    language: BriefLanguage;
    dossiers: Dossier[];
    matched: number;
  },
  generateBrief: GenerateBrief = (request) =>
    generateProceedingBrief(client, request),
): Promise<ReaderGroupedAnswer> {
  const sections = await mapConcurrent<Dossier, GeneratedSection>(
    dossiers,
    BRIEF_CONCURRENCY,
    async (dossier) => {
      try {
        return {
          dossier,
          brief: await generateBrief({ question, language, dossier }),
        };
      } catch (cause) {
        const failure =
          cause instanceof RateLimitedError
            ? ("provider_busy" as const)
            : ("generation_failed" as const);
        console.error(`Brief generation failed for ${dossier.apiId}`, cause);
        return { dossier, brief: null, failure };
      }
    },
  );
  return groupedAnswer(
    language,
    sections.map((section) => toSectionInput(section, language)),
    matched,
  );
}
