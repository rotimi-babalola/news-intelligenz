import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
  SIMPLE_SUMMARY_MAX_STATUS_LENGTH,
  SUMMARY_MAX_POINT_LENGTH,
} from "../constants";
import {
  emptyUsage,
  type AnswerSummaryClaimCategory,
  type AnswerSummaryPromptSection,
  type ExplainerProvider,
} from "./provider";
import { loadOrCreateReaderSummary, summaryCacheKey } from "./summary-cache";
import { cleanSummaryText } from "./summary-text";
import type { BriefLanguage, Dossier } from "./types";

export type GeneratedAnswerStatement = {
  text: string;
  claimIds: string[];
};

export type ValidatedClaimSummary = {
  lead: GeneratedAnswerStatement;
  points: GeneratedAnswerStatement[];
  statusNote?: GeneratedAnswerStatement;
};

type AnswerSummaryClaimRecord = {
  id: string;
  category: AnswerSummaryClaimCategory;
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

const MAX_CLAIMS_PER_SECTION = 8;
const MAX_CLAIMS_PER_SECTION_LARGE = 4;

const CATEGORY_PRIORITY: Record<AnswerSummaryClaimRecord["category"], number> =
  {
    direct: 0,
    context: 1,
    timeline: 2,
    unresolved: 3,
  };

function validateSummaryStatement(
  raw: unknown,
  allowed: ReadonlySet<string>,
  maxLength = SUMMARY_MAX_POINT_LENGTH,
): GeneratedAnswerStatement | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { text?: unknown; claimIds?: unknown };
  const text = cleanSummaryText(candidate.text, maxLength);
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

export function validateClaimSummaryInternal(
  raw: unknown,
  allowedClaimIds: readonly string[],
  options: {
    maxPoints: number;
    leadMaxLength: number;
    includeStatusNote?: boolean;
  },
): { summary: ValidatedClaimSummary; complete: boolean } | null {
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
    options.leadMaxLength,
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
    if (points.length >= options.maxPoints) break;
  }

  let statusNote: GeneratedAnswerStatement | undefined;
  if (options.includeStatusNote) {
    const candidateStatus = validateSummaryStatement(
      record.statusNote,
      allowed,
      SIMPLE_SUMMARY_MAX_STATUS_LENGTH,
    );
    if (candidateStatus && !seenText.has(candidateStatus.text.toLowerCase())) {
      statusNote = candidateStatus;
    }
  }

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

  // If the lead lacked valid claim IDs, salvage from surviving cited points
  // when at least two exist, but mark incomplete so it is not cached.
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

export function boundSectionsForPrompt(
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
        (a, b) => CATEGORY_PRIORITY[a.category] - CATEGORY_PRIORITY[b.category],
      )
      .slice(0, limit);
    return { ...section, claims: selected };
  });
}

export function buildAnswerPromptSections(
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

// Shared persistent-cache + validation + usage-logging runner for claim-grounded
// summaries (Section 02 answer summary and unified Simple mode summary).
export async function runClaimSummary<TSummary extends Prisma.InputJsonValue>(
  prisma: PrismaClient,
  {
    kind,
    event,
    errorLabel,
    question,
    language,
    dossiers,
    sections,
    provider,
    providerIdentity,
    buildSnapshot,
    validate,
    canCallProvider,
    callProvider,
    beforeSpend,
    extraLogFields,
  }: {
    kind: "answer" | "simple";
    event: string;
    errorLabel: string;
    question: string;
    language: BriefLanguage;
    dossiers: readonly Dossier[];
    sections: readonly AnswerSummarySectionRecord[];
    provider: ExplainerProvider;
    providerIdentity: string;
    buildSnapshot: (
      boundedSections: readonly AnswerSummarySectionRecord[],
    ) => unknown;
    validate: (
      raw: unknown,
      allowedIds: readonly string[],
    ) => { summary: TSummary; complete: boolean } | null;
    canCallProvider: boolean;
    callProvider: (
      boundedSections: readonly AnswerSummarySectionRecord[],
    ) => Promise<unknown>;
    beforeSpend?: () => Promise<void>;
    extraLogFields?: (summary: TSummary) => Record<string, unknown>;
  },
): Promise<TSummary | null> {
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
    kind,
    question,
    language,
    snapshot: buildSnapshot(boundedSections),
    providerIdentity,
  });

  return loadOrCreateReaderSummary<TSummary>(prisma, {
    key,
    kind,
    language,
    canGenerate: canCallProvider,
    beforeSpend,
    parseCached: (raw) => {
      const parsed = validate(raw, allowedIds);
      return parsed && parsed.complete ? parsed.summary : null;
    },
    generate: async () => {
      if (!canCallProvider) return null;
      const startedAt = Date.now();
      try {
        const raw = await callProvider(boundedSections);
        const validated = validate(raw, allowedIds);
        if (!validated) return null;
        const cacheable = validated.complete && !hasTransientFailure;
        const usage = provider.usage?.() ?? emptyUsage();
        const pointsCount = Array.isArray(
          (validated.summary as { points?: unknown }).points,
        )
          ? (validated.summary as { points: unknown[] }).points.length
          : 0;
        console.info(
          JSON.stringify({
            event,
            sections: boundedSections.length,
            points: pointsCount,
            ...(extraLogFields ? extraLogFields(validated.summary) : {}),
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
        console.error(errorLabel, cause);
        return null;
      }
    },
  });
}
