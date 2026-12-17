import type { PrismaClient } from "../generated/prisma/client";
import { mapConcurrent } from "../concurrency";
import { PROCEEDING_SELECTION_LIMIT } from "../dip/constants";
import {
  generateAnswerSummary,
  generateProceedingBrief,
  generateProceedingsSummary,
  type AnswerSummaryRequest,
  type BriefLanguage,
  type Dossier,
  type GeneratedAnswerSummary,
  type GeneratedProceedingsSummary,
  type ProceedingBrief,
  type ProceedingsSummaryRequest,
} from "../dip/explain/index";
import {
  searchFollowUpDossiers,
  searchProceedingDossiers,
} from "../dip/search/dossiers";
import { RateLimitedError } from "../jobs/index";
import {
  assembleAnswerSummary,
  buildAnswerSummaryCatalog,
  shouldSummarizeAnswer,
} from "./answer-summary";
import { decideFollowUp, type FollowUpDecision } from "./follow-up";
import {
  groupedAnswer,
  toSectionInput,
  type GeneratedSection,
  type ReaderGroupedAnswer,
} from "./grouped";
import {
  assembleProceedingsSummary,
  fallbackProceedingsSummary,
  type ProceedingsSummary,
} from "./proceedings-summary";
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

type SearchFollowUpResult = {
  pinned: Dossier[];
  global: Dossier[];
  enrichPages?: (dossiers: Dossier[]) => Promise<Dossier[]>;
};

type SearchFollowUp = (
  query: string,
  options: { pinnedApiIds: string[]; globalLimit: number },
) => Promise<SearchFollowUpResult>;

type FollowUpRequest = {
  question: string;
  language: BriefLanguage;
  proceedingApiIds: string[];
  forcePinned?: boolean;
};

// Follow-up resolution over scoped pinned retrieval + global switch check.
export async function selectForFollowUp(
  client: PrismaClient,
  {
    question,
    language,
    proceedingApiIds,
    forcePinned = false,
  }: FollowUpRequest,
  searchFollowUp: SearchFollowUp = (query, options) =>
    searchFollowUpDossiers(client, query, options),
): Promise<FollowUpDecision> {
  try {
    const result = await searchFollowUp(question, {
      pinnedApiIds: proceedingApiIds,
      globalLimit: forcePinned ? 0 : PROCEEDING_SELECTION_LIMIT,
    });
    const decision = decideFollowUp({
      pinnedApiIds: proceedingApiIds,
      pinnedDossiers: result.pinned,
      globalDossiers: result.global,
      language,
      forcePinned,
    });
    if (
      decision.kind !== "answer" ||
      !decision.dossiers.length ||
      !result.enrichPages
    )
      return decision;
    return {
      ...decision,
      dossiers: await result.enrichPages(decision.dossiers),
    };
  } catch (cause) {
    console.error("Follow-up search failed", cause);
    return {
      kind: "error",
      code: "search_failed",
      message: "The question search is unavailable right now. Try again.",
    };
  }
}

type BriefRequest = {
  question: string;
  language: BriefLanguage;
  dossier: Dossier;
};

type GenerateBrief = (request: BriefRequest) => Promise<ProceedingBrief>;

type GenerateAnswerSummaryFn = (
  request: AnswerSummaryRequest,
) => Promise<GeneratedAnswerSummary | null>;

// "Show all" can match every dossier in the search window. Briefs are paid
// provider calls, so run a few at a time instead of opening one call per
// match; results keep the input order.
const BRIEF_CONCURRENCY = 3;

function hasSummaryCache(client: PrismaClient): boolean {
  return Boolean(
    client &&
    typeof client === "object" &&
    "readerSummary" in client &&
    client.readerSummary,
  );
}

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
    includeSummary = true,
  }: {
    question: string;
    language: BriefLanguage;
    dossiers: Dossier[];
    matched: number;
    includeSummary?: boolean;
  },
  generateBrief: GenerateBrief = (request) =>
    generateProceedingBrief(client, request),
  generateSummary?: GenerateAnswerSummaryFn,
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
  const sectionInputs = sections.map((section) =>
    toSectionInput(section, language),
  );
  const base = groupedAnswer(language, sectionInputs, matched);

  if (!includeSummary) {
    const { summary: _omitted, ...withoutSummary } = base;
    void _omitted;
    return withoutSummary;
  }

  if (!shouldSummarizeAnswer(base.sections)) {
    return base;
  }

  const runSummary: GenerateAnswerSummaryFn =
    generateSummary ??
    (hasSummaryCache(client)
      ? (request) => generateAnswerSummary(client, request)
      : async () => null);

  let generatedSummary: GeneratedAnswerSummary | null = null;
  try {
    const { sectionRecords } = buildAnswerSummaryCatalog(base.sections);
    generatedSummary = await runSummary({
      question,
      language,
      dossiers,
      sections: sectionRecords,
    });
  } catch (cause) {
    console.error("Answer summary failed", cause);
  }

  const summary = assembleAnswerSummary(
    generatedSummary,
    base.sections,
    base.status,
    language,
  );
  return { ...base, ...(summary ? { summary } : {}) };
}

type GenerateProceedingsSummaryFn = (
  request: ProceedingsSummaryRequest,
) => Promise<GeneratedProceedingsSummary | null>;

// Summarizes the exact shown parliamentary proceedings for Section 01,
// validating IDs and falling back deterministically so /ask never breaks.
export async function summarizeProceedings(
  client: PrismaClient,
  {
    question,
    language,
    dossiers,
  }: {
    question: string;
    language: BriefLanguage;
    dossiers: Dossier[];
  },
  generateSummary: GenerateProceedingsSummaryFn = (request) =>
    generateProceedingsSummary(client, request),
): Promise<ProceedingsSummary> {
  if (!dossiers.length) {
    return fallbackProceedingsSummary([], language);
  }
  try {
    const generated = await generateSummary({
      question,
      language,
      dossiers,
    });
    return assembleProceedingsSummary(generated, dossiers, language);
  } catch (cause) {
    console.error("Proceedings summary failed", cause);
    return fallbackProceedingsSummary(dossiers, language);
  }
}
