import type { PrismaClient } from "../../generated/prisma/client";
import {
  BRIEF_ASSEMBLY_VERSION,
  SUMMARY_MAX_POINT_LENGTH,
  SUMMARY_MAX_POINTS,
} from "../constants";
import {
  buildAnswerPromptSections,
  runClaimSummary,
  validateClaimSummaryInternal,
  type AnswerSummarySectionRecord,
  type GeneratedAnswerStatement,
} from "./claim-summary";
import { proceedingsSnapshotFingerprint } from "./proceedings-summary";
import { chatCompletionsProvider, type ExplainerProvider } from "./provider";
import type { BriefLanguage, Dossier } from "./types";

export type { AnswerSummarySectionRecord };

export type GeneratedAnswerSummary = {
  lead: GeneratedAnswerStatement;
  points: GeneratedAnswerStatement[];
};

export type AnswerSummaryRequest = {
  question: string;
  language: BriefLanguage;
  dossiers: Dossier[];
  sections: AnswerSummarySectionRecord[];
};

function validateAnswerSummaryInternal(
  raw: unknown,
  allowedClaimIds: readonly string[],
): { summary: GeneratedAnswerSummary; complete: boolean } | null {
  const result = validateClaimSummaryInternal(raw, allowedClaimIds, {
    maxPoints: SUMMARY_MAX_POINTS,
    leadMaxLength: SUMMARY_MAX_POINT_LENGTH,
  });
  if (!result) return null;
  return {
    summary: { lead: result.summary.lead, points: result.summary.points },
    complete: result.complete,
  };
}

// Validates model or cached answer summary output strictly against the supplied
// verified claim IDs, dropping any statement lacking a valid claim ID.
export function validateAnswerSummaryResponse(
  raw: unknown,
  allowedClaimIds: readonly string[],
): GeneratedAnswerSummary | null {
  return validateAnswerSummaryInternal(raw, allowedClaimIds)?.summary ?? null;
}

// Deterministic snapshot covering both underlying dossier/step/document versions
// and the verified brief claims so any record, brief, or prompt change invalidates cache.
export function answerSnapshotFingerprint(
  dossiers: readonly Dossier[],
  sections: readonly AnswerSummarySectionRecord[],
) {
  return [
    BRIEF_ASSEMBLY_VERSION,
    proceedingsSnapshotFingerprint(dossiers),
    sections.map((section) => [
      section.proceedingApiId,
      section.reason,
      section.missing,
      section.claims.map((claim) => [
        claim.id,
        claim.category,
        claim.text,
        claim.citationUrl,
        claim.citationLabel,
      ]),
    ]),
  ];
}

// Generates (or loads from the shared PostgreSQL summary cache) a condensed
// Section 02 cited answer summary exclusively from already-verified claims.
// Returns null on provider failure or empty validated output, and never caches
// fallbacks, salvaged outputs, or mixed answers with transient section failures.
export function generateAnswerSummary(
  prisma: PrismaClient,
  { question, language, dossiers, sections }: AnswerSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
  options: { beforeSpend?: () => Promise<void> } = {},
): Promise<GeneratedAnswerSummary | null> {
  return runClaimSummary<GeneratedAnswerSummary>(prisma, {
    kind: "answer",
    event: "answer_summary",
    errorLabel: "Answer summary generation failed",
    question,
    language,
    dossiers,
    sections,
    provider,
    providerIdentity: provider.answerSummaryIdentity ?? provider.identity,
    buildSnapshot: (boundedSections) =>
      answerSnapshotFingerprint(dossiers, boundedSections),
    validate: validateAnswerSummaryInternal,
    canCallProvider: Boolean(provider.summarizeAnswer),
    beforeSpend: options.beforeSpend,
    callProvider: (boundedSections) =>
      provider.summarizeAnswer!({
        question: question.trim(),
        language,
        sections: buildAnswerPromptSections(boundedSections),
      }),
  });
}
