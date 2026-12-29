import type { PrismaClient } from "../../generated/prisma/client";
import {
  SIMPLE_SUMMARY_MAX_POINTS,
  SUMMARY_MAX_LEAD_LENGTH,
  SUMMARY_MAX_TOPIC_LENGTH,
} from "../constants";
import { answerSnapshotFingerprint } from "./answer-summary";
import {
  boundSectionsForPrompt,
  buildAnswerPromptSections,
  runClaimSummary,
  validateClaimSummaryInternal,
  type AnswerSummarySectionRecord,
  type GeneratedAnswerStatement,
} from "./claim-summary";
import { shortenOfficialTitle } from "./proceedings-summary";
import {
  chatCompletionsProvider,
  type ExplainerProvider,
  type SimpleSummaryPromptProceeding,
} from "./provider";
import type { BriefLanguage, Dossier } from "./types";

export type GeneratedSimpleSummary = {
  lead: GeneratedAnswerStatement;
  points: GeneratedAnswerStatement[];
  statusNote?: GeneratedAnswerStatement;
};

export type SimpleSummaryProceedingRecord = SimpleSummaryPromptProceeding;

export type SimpleSummaryRequest = {
  question: string;
  language: BriefLanguage;
  dossiers: Dossier[];
  proceedings: SimpleSummaryProceedingRecord[];
  sections: AnswerSummarySectionRecord[];
};

function validateSimpleSummaryInternal(
  raw: unknown,
  allowedClaimIds: readonly string[],
): { summary: GeneratedSimpleSummary; complete: boolean } | null {
  return validateClaimSummaryInternal(raw, allowedClaimIds, {
    maxPoints: SIMPLE_SUMMARY_MAX_POINTS,
    leadMaxLength: SUMMARY_MAX_LEAD_LENGTH,
    includeStatusNote: true,
  });
}

// Validates model or cached simple summary output strictly against supplied
// verified claim IDs, stripping unknown IDs and dropping uncited statements.
export function validateSimpleSummaryResponse(
  raw: unknown,
  allowedClaimIds: readonly string[],
): GeneratedSimpleSummary | null {
  return validateSimpleSummaryInternal(raw, allowedClaimIds)?.summary ?? null;
}

function buildSimplePromptProceedings(
  proceedings: readonly SimpleSummaryProceedingRecord[],
): SimpleSummaryPromptProceeding[] {
  return proceedings.map((item) => ({
    proceedingApiId: item.proceedingApiId,
    title: item.title
      ? shortenOfficialTitle(item.title, SUMMARY_MAX_TOPIC_LENGTH).short
      : null,
    type: item.type,
    deliberationState: item.deliberationState,
    lastActivity: item.lastActivity,
  }));
}

// Deterministic snapshot covering underlying dossier/step/document versions,
// normalized compact proceeding metadata, and bounded verified brief claims so
// callers and generateSimpleSummary always derive the exact same cache key.
export function simpleSnapshotFingerprint(
  dossiers: readonly Dossier[],
  proceedings: readonly SimpleSummaryProceedingRecord[],
  sections: readonly AnswerSummarySectionRecord[],
) {
  const compactProceedings = buildSimplePromptProceedings(proceedings);
  const boundedSections = boundSectionsForPrompt(sections);
  return [
    answerSnapshotFingerprint(dossiers, boundedSections),
    compactProceedings.map((item) => [
      item.proceedingApiId,
      item.title,
      item.type,
      item.deliberationState,
      item.lastActivity,
    ]),
  ];
}

// Generates (or loads from PostgreSQL reader_summaries with kind "simple") a
// unified plain-language summary strictly from already-verified brief claims
// and compact localized proceeding metadata. Never caches fallbacks, salvaged
// outputs, or mixed answers containing transient section failures.
export function generateSimpleSummary(
  prisma: PrismaClient,
  { question, language, dossiers, proceedings, sections }: SimpleSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
  options: { beforeSpend?: () => Promise<void> } = {},
): Promise<GeneratedSimpleSummary | null> {
  const compactProceedings = buildSimplePromptProceedings(proceedings);
  return runClaimSummary<GeneratedSimpleSummary>(prisma, {
    kind: "simple",
    event: "simple_summary",
    errorLabel: "Simple summary generation failed",
    question,
    language,
    dossiers,
    sections,
    provider,
    providerIdentity: provider.simpleSummaryIdentity ?? provider.identity,
    buildSnapshot: (boundedSections) =>
      simpleSnapshotFingerprint(dossiers, compactProceedings, boundedSections),
    validate: validateSimpleSummaryInternal,
    canCallProvider: Boolean(provider.summarizeSimple),
    beforeSpend: options.beforeSpend,
    callProvider: (boundedSections) =>
      provider.summarizeSimple!({
        question: question.trim(),
        language,
        proceedings: compactProceedings,
        sections: buildAnswerPromptSections(boundedSections),
      }),
    extraLogFields: (summary) => ({
      hasStatusNote: Boolean(summary.statusNote),
    }),
  });
}
