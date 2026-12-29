import type { PrismaClient } from "../generated/prisma/client";
import { mapConcurrent } from "../concurrency";
import { PROCEEDING_SELECTION_LIMIT } from "../dip/constants";
import {
  generateAnswerSummary,
  generateProceedingBrief,
  generateProceedingsSummary,
  generateSimpleSummary,
  type AnswerSummaryRequest,
  type BriefLanguage,
  type Dossier,
  type GeneratedAnswerSummary,
  type GeneratedProceedingsSummary,
  type GeneratedSimpleSummary,
  type ProceedingBrief,
  type ProceedingsSummaryRequest,
  type SimpleSummaryRequest,
} from "../dip/explain/index";
import {
  searchFollowUpDossiers,
  searchProceedingDossiers,
} from "../dip/search/dossiers";
import { RateLimitedError } from "../jobs/index";
import {
  buildAnswerSummaryCatalog,
  shouldSummarizeAnswer,
  withAnswerSummary,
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
import {
  buildSimpleSummaryProceedings,
  withSimpleSummary,
} from "./simple-summary";
import { rethrowSpendRefusal, type ReaderSpendGuard } from "./spend-guard";

type SelectionRequest = {
  question: string;
  language: BriefLanguage;
  // Omitted means the server resolves the capped set in reading order.
  proceedingApiIds?: string[];
  // Lifts the reading-length cap for the reader's "show all" request.
  all?: boolean;
  beforeSpend?: ReaderSpendGuard;
};

type SearchDossiers = (query: string, limit: number) => Promise<Dossier[]>;

// One search path for the /api/ask route and the cold /ask page, so a pasted
// link renders the answer an in-page search would.
export async function selectForAnswer(
  client: PrismaClient,
  { question, language, proceedingApiIds, all, beforeSpend }: SelectionRequest,
  searchDossiers: SearchDossiers = (query, limit) =>
    searchProceedingDossiers(client, query, limit, { beforeSpend }),
): Promise<AskSelection> {
  let dossiers: Dossier[];
  try {
    dossiers = await searchDossiers(question, PROCEEDING_SELECTION_LIMIT);
  } catch (cause) {
    rethrowSpendRefusal(cause);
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
  beforeSpend?: ReaderSpendGuard;
};

// Follow-up resolution over scoped pinned retrieval + global switch check.
export async function selectForFollowUp(
  client: PrismaClient,
  {
    question,
    language,
    proceedingApiIds,
    forcePinned = false,
    beforeSpend,
  }: FollowUpRequest,
  searchFollowUp: SearchFollowUp = (query, options) =>
    searchFollowUpDossiers(client, query, options, { beforeSpend }),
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
    rethrowSpendRefusal(cause);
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

type GenerateSimpleSummaryFn = (
  request: SimpleSummaryRequest,
) => Promise<GeneratedSimpleSummary | null>;

type SummaryMode = "simple" | "detailed" | "none";

type AnswerProceedingsDeps = {
  generateBrief?: GenerateBrief;
  generateSummary?: GenerateAnswerSummaryFn;
  generateSimple?: GenerateSimpleSummaryFn;
};

// "Show all" can match every dossier in the search window. Briefs are paid
// provider calls, so run a few at a time instead of opening one call per
// match; results keep the input order.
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
    summaryMode = "detailed",
    beforeSpend,
  }: {
    question: string;
    language: BriefLanguage;
    dossiers: Dossier[];
    matched: number;
    summaryMode?: SummaryMode;
    beforeSpend?: ReaderSpendGuard;
  },
  deps: AnswerProceedingsDeps = {},
): Promise<ReaderGroupedAnswer> {
  const generateBrief =
    deps.generateBrief ??
    ((request) =>
      generateProceedingBrief(client, request, undefined, { beforeSpend }));
  const generateSummary =
    deps.generateSummary ??
    ((request) =>
      generateAnswerSummary(client, request, undefined, { beforeSpend }));
  const generateSimple =
    deps.generateSimple ??
    ((request) =>
      generateSimpleSummary(client, request, undefined, { beforeSpend }));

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
        rethrowSpendRefusal(cause);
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

  if (summaryMode === "none" || !shouldSummarizeAnswer(base.sections)) {
    return base;
  }

  const { sectionRecords, citationsById } = buildAnswerSummaryCatalog(
    base.sections,
  );

  if (summaryMode === "simple") {
    let generatedSimple: GeneratedSimpleSummary | null = null;
    try {
      generatedSimple = await generateSimple({
        question,
        language,
        dossiers,
        proceedings: buildSimpleSummaryProceedings(base.sections),
        sections: sectionRecords,
      });
    } catch (cause) {
      rethrowSpendRefusal(cause);
      console.error("Simple summary failed", cause);
    }
    return withSimpleSummary(base, generatedSimple, citationsById);
  }

  let generatedSummary: GeneratedAnswerSummary | null = null;
  try {
    generatedSummary = await generateSummary({
      question,
      language,
      dossiers,
      sections: sectionRecords,
    });
  } catch (cause) {
    rethrowSpendRefusal(cause);
    console.error("Answer summary failed", cause);
  }

  return withAnswerSummary(base, generatedSummary, citationsById);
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
    beforeSpend,
  }: {
    question: string;
    language: BriefLanguage;
    dossiers: Dossier[];
    beforeSpend?: ReaderSpendGuard;
  },
  generateSummary: GenerateProceedingsSummaryFn = (request) =>
    generateProceedingsSummary(client, request, undefined, { beforeSpend }),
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
    rethrowSpendRefusal(cause);
    console.error("Proceedings summary failed", cause);
    return fallbackProceedingsSummary(dossiers, language);
  }
}
