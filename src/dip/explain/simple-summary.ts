import type { PrismaClient } from "../../generated/prisma/client";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  SIMPLE_SUMMARY_MAX_POINTS,
  SIMPLE_SUMMARY_MAX_STATUS_LENGTH,
  SUMMARY_MAX_LEAD_LENGTH,
  SUMMARY_MAX_POINT_LENGTH,
  SUMMARY_MAX_TOPIC_LENGTH,
} from "../constants";
import {
  answerSnapshotFingerprint,
  boundSectionsForPrompt,
  buildAnswerPromptSections,
  validateSummaryStatement,
  type AnswerSummarySectionRecord,
  type GeneratedAnswerStatement,
} from "./answer-summary";
import { shortenOfficialTitle } from "./proceedings-summary";
import {
  chatCompletionsProvider,
  emptyUsage,
  type ExplainerProvider,
  type SimpleSummaryPromptProceeding,
} from "./provider";
import { loadOrCreateReaderSummary, summaryCacheKey } from "./summary-cache";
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
  if (!raw || typeof raw !== "object") return null;
  const record = raw as {
    lead?: unknown;
    points?: unknown;
    statusNote?: unknown;
  };
  if (!Array.isArray(record.points)) return null;

  const allowed = new Set(allowedClaimIds);
  const lead = validateSummaryStatement(
    record.lead,
    allowed,
    SUMMARY_MAX_LEAD_LENGTH,
  );

  const seenText = new Set<string>(lead ? [lead.text.toLowerCase()] : []);
  const points: GeneratedAnswerStatement[] = [];
  for (const entry of record.points) {
    const validated = validateSummaryStatement(
      entry,
      allowed,
      SUMMARY_MAX_POINT_LENGTH,
    );
    if (!validated) continue;
    const key = validated.text.toLowerCase();
    if (seenText.has(key)) continue;
    seenText.add(key);
    points.push(validated);
    if (points.length >= SIMPLE_SUMMARY_MAX_POINTS) break;
  }

  const candidateStatus = validateSummaryStatement(
    record.statusNote,
    allowed,
    SIMPLE_SUMMARY_MAX_STATUS_LENGTH,
  );
  const statusNote =
    candidateStatus && !seenText.has(candidateStatus.text.toLowerCase())
      ? candidateStatus
      : undefined;

  if (lead) {
    if (!points.length) return null;
    return {
      summary: {
        lead,
        points,
        ...(statusNote ? { statusNote } : {}),
      },
      complete: true,
    };
  }

  // Salvage from surviving cited points when the lead lacked valid claim IDs,
  // marking incomplete so salvaged outputs are never persisted in cache.
  if (points.length >= 2) {
    const [promoted, ...rest] = points;
    return {
      summary: {
        lead: promoted!,
        points: rest,
        ...(statusNote ? { statusNote } : {}),
      },
      complete: false,
    };
  }
  return null;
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
// localized proceeding metadata, and verified brief claims so any source,
// metadata, or brief change invalidates the cached simple summary.
export function simpleSnapshotFingerprint(
  dossiers: readonly Dossier[],
  proceedings: readonly SimpleSummaryProceedingRecord[],
  sections: readonly AnswerSummarySectionRecord[],
) {
  return [
    answerSnapshotFingerprint(dossiers, sections),
    proceedings.map((item) => [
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
export async function generateSimpleSummary(
  prisma: PrismaClient,
  { question, language, dossiers, proceedings, sections }: SimpleSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
): Promise<GeneratedSimpleSummary | null> {
  if (!dossiers.length || !sections.length) return null;
  if (!question.trim() || question.length > MAX_BRIEF_QUESTION_LENGTH)
    return null;
  if (language !== "en" && language !== "de") return null;

  const boundedSections = boundSectionsForPrompt(sections);
  const allowedIds = boundedSections.flatMap((section) =>
    section.claims.map((claim) => claim.id),
  );
  if (!allowedIds.length) return null;

  const compactProceedings = buildSimplePromptProceedings(proceedings);
  const hasTransientFailure = boundedSections.some(
    (section) => section.transientFailure,
  );
  const key = summaryCacheKey({
    kind: "simple",
    question,
    language,
    snapshot: simpleSnapshotFingerprint(
      dossiers,
      compactProceedings,
      boundedSections,
    ),
    providerIdentity: provider.simpleSummaryIdentity ?? provider.identity,
  });

  return loadOrCreateReaderSummary<GeneratedSimpleSummary>(prisma, {
    key,
    kind: "simple",
    language,
    parseCached: (raw) => {
      const parsed = validateSimpleSummaryInternal(raw, allowedIds);
      return parsed && parsed.complete ? parsed.summary : null;
    },
    generate: async () => {
      if (!provider.summarizeSimple) return null;
      const startedAt = Date.now();
      try {
        const raw = await provider.summarizeSimple({
          question: question.trim(),
          language,
          proceedings: compactProceedings,
          sections: buildAnswerPromptSections(boundedSections),
        });
        const validated = validateSimpleSummaryInternal(raw, allowedIds);
        if (!validated) return null;
        const cacheable = validated.complete && !hasTransientFailure;
        const usage = provider.usage?.() ?? emptyUsage();
        console.info(
          JSON.stringify({
            event: "simple_summary",
            sections: boundedSections.length,
            points: validated.summary.points.length,
            hasStatusNote: Boolean(validated.summary.statusNote),
            complete: validated.complete,
            cacheable,
            language,
            questionHash: key.slice(0, 12),
            durationMs: Date.now() - startedAt,
            ...usage,
          }),
        );
        return { value: validated.summary, cacheable };
      } catch (cause) {
        console.error("Simple summary generation failed", cause);
        return null;
      }
    },
  });
}
