import type { PrismaClient } from "../../generated/prisma/client";
import {
  BRIEF_ASSEMBLY_VERSION,
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
  SUMMARY_MAX_POINT_LENGTH,
  SUMMARY_MAX_POINTS,
} from "../constants";
import { proceedingsSnapshotFingerprint } from "./proceedings-summary";
import {
  chatCompletionsProvider,
  emptyUsage,
  type AnswerSummaryPromptSection,
  type ExplainerProvider,
} from "./provider";
import { loadOrCreateReaderSummary, summaryCacheKey } from "./summary-cache";
import type { BriefLanguage, Dossier } from "./types";

type GeneratedAnswerStatement = {
  text: string;
  claimIds: string[];
};

export type GeneratedAnswerSummary = {
  lead: GeneratedAnswerStatement;
  points: GeneratedAnswerStatement[];
};

type AnswerSummaryClaimRecord = {
  id: string;
  category: "direct" | "context" | "timeline" | "unresolved";
  text: string;
  citationUrl: string;
  citationLabel: string;
};

export type AnswerSummarySectionRecord = {
  proceedingApiId: string;
  reason: string;
  missing: string[];
  // True when this section failed transiently (generation_failed / provider_busy);
  // prevents persisting a partial-outage summary in PostgreSQL.
  transientFailure?: boolean;
  claims: AnswerSummaryClaimRecord[];
};

export type AnswerSummaryRequest = {
  question: string;
  language: BriefLanguage;
  dossiers: Dossier[];
  sections: AnswerSummarySectionRecord[];
};

const MAX_CLAIMS_PER_SECTION = 8;
const MAX_CLAIMS_PER_SECTION_LARGE = 4;

const CATEGORY_PRIORITY: Record<AnswerSummaryClaimRecord["category"], number> =
  {
    direct: 0,
    context: 1,
    timeline: 2,
    unresolved: 3,
  };

function cleanStatementText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  if (trimmed.length <= maxLength) return trimmed;
  const slice = trimmed.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut =
    lastSpace >= Math.floor(maxLength * 0.55)
      ? slice.slice(0, lastSpace)
      : slice;
  return `${cut.replace(/[,;:\-–—\s]+$/, "").trimEnd()}…`;
}

function validateStatement(
  raw: unknown,
  allowed: ReadonlySet<string>,
): GeneratedAnswerStatement | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { text?: unknown; claimIds?: unknown };
  const text = cleanStatementText(candidate.text, SUMMARY_MAX_POINT_LENGTH);
  if (!text || !Array.isArray(candidate.claimIds)) return null;

  const seen = new Set<string>();
  const claimIds: string[] = [];
  for (const entry of candidate.claimIds) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (!id || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    claimIds.push(id);
  }
  if (!claimIds.length) return null;
  return { text, claimIds };
}

function validateAnswerSummaryInternal(
  raw: unknown,
  allowedClaimIds: readonly string[],
): { summary: GeneratedAnswerSummary; complete: boolean } | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { lead?: unknown; points?: unknown };
  if (!Array.isArray(record.points)) return null;

  const allowed = new Set(allowedClaimIds);
  const lead = validateStatement(record.lead, allowed);

  const seenText = new Set<string>();
  const points: GeneratedAnswerStatement[] = [];
  for (const entry of record.points) {
    const validated = validateStatement(entry, allowed);
    if (!validated) continue;
    const key = validated.text.toLowerCase();
    if (seenText.has(key)) continue;
    seenText.add(key);
    points.push(validated);
    if (points.length >= SUMMARY_MAX_POINTS) break;
  }

  if (lead) {
    if (!points.length) return null;
    return { summary: { lead, points }, complete: true };
  }

  // If the lead lacked valid claim IDs, salvage from surviving cited points
  // when at least two exist, but mark incomplete so it is not cached.
  if (points.length >= 2) {
    const [promoted, ...rest] = points;
    return {
      summary: { lead: promoted!, points: rest },
      complete: false,
    };
  }
  return null;
}

// Validates model or cached answer summary output strictly against the supplied
// verified claim IDs, dropping any statement lacking a valid claim ID.
export function validateAnswerSummaryResponse(
  raw: unknown,
  allowedClaimIds: readonly string[],
): GeneratedAnswerSummary | null {
  return (
    validateAnswerSummaryInternal(raw, allowedClaimIds)?.summary ?? null
  );
}

function boundSectionsForPrompt(
  sections: readonly AnswerSummarySectionRecord[],
): AnswerSummarySectionRecord[] {
  const limit =
    sections.length > MULTI_PROCEEDING_LIMIT
      ? MAX_CLAIMS_PER_SECTION_LARGE
      : MAX_CLAIMS_PER_SECTION;

  return sections.map((section) => {
    if (section.claims.length <= limit) return section;
    const selected = [...section.claims]
      .sort(
        (a, b) =>
          CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category],
      )
      .slice(0, limit);
    return { ...section, claims: selected };
  });
}

function buildAnswerPromptSections(
  sections: readonly AnswerSummarySectionRecord[],
): AnswerSummaryPromptSection[] {
  return sections.map((section) => ({
    proceedingApiId: section.proceedingApiId,
    reason: section.reason,
    missing: section.missing,
    claims: section.claims.map(({ id, category, text }) => ({
      id,
      category,
      text,
    })),
  }));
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
export async function generateAnswerSummary(
  prisma: PrismaClient,
  { question, language, dossiers, sections }: AnswerSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
): Promise<GeneratedAnswerSummary | null> {
  if (!dossiers.length || !sections.length) return null;
  if (!question.trim() || question.length > MAX_BRIEF_QUESTION_LENGTH)
    return null;
  if (language !== "en" && language !== "de") return null;

  const boundedSections = boundSectionsForPrompt(sections);
  const allowedIds = boundedSections.flatMap((section) =>
    section.claims.map((claim) => claim.id),
  );
  if (!allowedIds.length) return null;

  const hasTransientFailure = boundedSections.some(
    (section) => section.transientFailure,
  );
  const key = summaryCacheKey({
    kind: "answer",
    question,
    language,
    snapshot: answerSnapshotFingerprint(dossiers, boundedSections),
    providerIdentity: provider.answerSummaryIdentity ?? provider.identity,
  });

  return loadOrCreateReaderSummary<GeneratedAnswerSummary>(prisma, {
    key,
    kind: "answer",
    language,
    parseCached: (raw) => {
      const parsed = validateAnswerSummaryInternal(raw, allowedIds);
      return parsed && parsed.complete ? parsed.summary : null;
    },
    generate: async () => {
      if (!provider.summarizeAnswer) return null;
      const startedAt = Date.now();
      try {
        const raw = await provider.summarizeAnswer({
          question: question.trim(),
          language,
          sections: buildAnswerPromptSections(boundedSections),
        });
        const validated = validateAnswerSummaryInternal(raw, allowedIds);
        if (!validated) return null;
        const cacheable = validated.complete && !hasTransientFailure;
        const usage = provider.usage?.() ?? emptyUsage();
        console.info(
          JSON.stringify({
            event: "answer_summary",
            sections: boundedSections.length,
            points: validated.summary.points.length,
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
        console.error("Answer summary generation failed", cause);
        return null;
      }
    },
  });
}
