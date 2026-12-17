import { SUMMARY_FALLBACK_MAX_POINTS } from "../dip/constants";
import type {
  AnswerConfidence,
  AnswerSummarySectionRecord,
  BriefLanguage,
  GeneratedAnswerSummary,
} from "../dip/explain/index";
import { format, messages as catalog, plural } from "../i18n/index";
import type { ReaderCitation, ReaderClaim } from "./answer";
import type { ReaderSection, SectionReason } from "./grouped";

export type ReaderAnswerSummaryPoint = {
  text: string;
  citations: ReaderCitation[];
};

type ReaderGapReason = Exclude<SectionReason, "answered">;

export type ReaderAnswerGap = {
  reasons: ReaderGapReason[];
  missingFacts?: string[];
  canRetry: boolean;
  note: string;
};

export type ReaderAnswerSummary = {
  lead: string;
  // Present on model-synthesized summaries; omitted on static catalog fallback lead.
  leadCitations?: ReaderCitation[];
  points: ReaderAnswerSummaryPoint[];
  fallback?: boolean;
  gap?: ReaderAnswerGap;
};

export type ReaderCitedSource = {
  kind: "document" | "step";
  label: string;
  url: string;
  lang?: "de";
};

const NON_ANSWER_REASONS = new Set<SectionReason>([
  "abstain",
  "generation_failed",
  "provider_busy",
]);

const MAX_GAP_MISSING_FACTS = 2;

function sectionClaims(section: ReaderSection): ReaderClaim[] {
  if (section.reason === "abstain") return [];
  return [
    ...(section.answer.shortAnswer ?? []),
    ...(section.answer.context ?? []),
    ...(section.answer.timeline ?? []),
    ...(section.answer.unresolved ?? []),
  ];
}

// False when every shown section abstains or fails (or carries no verified claims),
// so callers skip synthesis and render outcome cards directly with no toggle.
export function shouldSummarizeAnswer(
  sections: readonly ReaderSection[],
): boolean {
  return sections.some(
    (section) =>
      !NON_ANSWER_REASONS.has(section.reason) &&
      sectionClaims(section).length > 0,
  );
}

// Extracts and deduplicates all cited parliamentary documents/pages and
// proceeding steps across the grouped sections, ordering documents first.
export function collectCitedSources(
  sections: readonly ReaderSection[],
): ReaderCitedSource[] {
  const seen = new Set<string>();
  const documents: ReaderCitedSource[] = [];
  const steps: ReaderCitedSource[] = [];

  for (const section of sections) {
    for (const claim of sectionClaims(section)) {
      const { url, label, lang } = claim.citation;
      if (seen.has(url)) continue;
      seen.add(url);
      const kind =
        url.startsWith("/source/document/") || url.startsWith("page:")
          ? ("document" as const)
          : ("step" as const);
      const entry: ReaderCitedSource = {
        kind,
        label,
        url,
        ...(lang ? { lang } : {}),
      };
      if (kind === "document") documents.push(entry);
      else steps.push(entry);
    }
  }

  return [...documents, ...steps];
}

// Builds a concise localized gap note for partial or mixed grouped answers so
// important limitations (and a retry affordance on failed sections) stay visible
// in the condensed view.
export function deriveAnswerGap(
  sections: readonly ReaderSection[],
  status: AnswerConfidence,
  language: BriefLanguage,
): ReaderAnswerGap | undefined {
  if (status === "supported" || !shouldSummarizeAnswer(sections)) {
    return undefined;
  }

  const reasons: ReaderGapReason[] = [];
  const seenReasons = new Set<ReaderGapReason>();
  const missingFacts: string[] = [];
  const seenMissing = new Set<string>();
  let unprocessedCount = 0;
  let unknownStageCount = 0;
  let abstainCount = 0;
  let failedCount = 0;

  for (const section of sections) {
    if (section.reason !== "answered" && !seenReasons.has(section.reason)) {
      seenReasons.add(section.reason);
      reasons.push(section.reason);
    }
    if (section.reason === "unprocessed_document") unprocessedCount++;
    else if (section.reason === "unknown_stage") unknownStageCount++;
    else if (section.reason === "abstain") abstainCount++;
    else if (
      section.reason === "generation_failed" ||
      section.reason === "provider_busy"
    ) {
      failedCount++;
    }
    for (const rawFact of section.answer.missing ?? []) {
      const fact = rawFact.trim();
      if (!fact) continue;
      const normalized = fact.toLowerCase();
      if (seenMissing.has(normalized)) continue;
      seenMissing.add(normalized);
      missingFacts.push(fact);
    }
  }

  const copy = catalog[language].ask.answer.gap;
  const single = sections.length === 1;
  const parts: string[] = [];

  if (unprocessedCount > 0) {
    parts.push(
      single
        ? copy.unprocessedSingle
        : plural(language, unprocessedCount, copy.unprocessedMany),
    );
  }
  if (unknownStageCount > 0) {
    parts.push(
      single
        ? copy.unknownStageSingle
        : plural(language, unknownStageCount, copy.unknownStageMany),
    );
  }
  if (missingFacts.length > 0) {
    parts.push(
      format(copy.missingFacts, {
        facts: missingFacts.slice(0, MAX_GAP_MISSING_FACTS).join("; "),
      }),
    );
  }
  if (abstainCount > 0) {
    parts.push(plural(language, abstainCount, copy.abstainMany));
  }
  if (failedCount > 0) {
    parts.push(plural(language, failedCount, copy.failedMany));
  }
  if (!parts.length) {
    parts.push(copy.partialFallback);
  }

  return {
    reasons,
    ...(missingFacts.length ? { missingFacts } : {}),
    canRetry: failedCount > 0,
    note: parts.join(" "),
  };
}

// Assigns deterministic synthetic claim IDs (c1, c2, ...) across all shown
// sections' verified claims for synthesis and deterministic citation lookup.
export function buildAnswerSummaryCatalog(sections: readonly ReaderSection[]): {
  sectionRecords: AnswerSummarySectionRecord[];
  citationsById: Map<string, ReaderCitation>;
} {
  const citationsById = new Map<string, ReaderCitation>();
  let nextId = 1;

  const sectionRecords: AnswerSummarySectionRecord[] = sections.map(
    (section) => {
      const transientFailure =
        section.reason === "generation_failed" ||
        section.reason === "provider_busy";
      const claims: AnswerSummarySectionRecord["claims"] = [];
      if (section.reason !== "abstain") {
        const categories = [
          ["direct", section.answer.shortAnswer],
          ["context", section.answer.context],
          ["timeline", section.answer.timeline],
          ["unresolved", section.answer.unresolved],
        ] as const;
        for (const [category, list] of categories) {
          for (const claim of list ?? []) {
            const id = `c${nextId++}`;
            citationsById.set(id, claim.citation);
            claims.push({
              id,
              category,
              text: claim.text,
              citationUrl: claim.citation.url,
              citationLabel: claim.citation.label,
            });
          }
        }
      }
      return {
        proceedingApiId: section.proceeding.apiId,
        reason: section.reason,
        missing: section.answer.missing ?? [],
        ...(transientFailure ? { transientFailure: true } : {}),
        claims,
      };
    },
  );

  return { sectionRecords, citationsById };
}

function resolveCitations(
  claimIds: readonly string[],
  citationsById: ReadonlyMap<string, ReaderCitation>,
): ReaderCitation[] {
  const seenUrl = new Set<string>();
  const citations: ReaderCitation[] = [];
  for (const rawId of claimIds) {
    const citation = citationsById.get(rawId.trim());
    if (!citation || seenUrl.has(citation.url)) continue;
    seenUrl.add(citation.url);
    citations.push(citation);
  }
  return citations;
}

function collectRoundRobinClaims(
  pools: readonly (readonly ReaderClaim[])[],
  maxPoints: number,
): ReaderAnswerSummaryPoint[] {
  const points: ReaderAnswerSummaryPoint[] = [];
  const byText = new Map<string, ReaderAnswerSummaryPoint>();
  const maxDepth = pools.reduce((max, pool) => Math.max(max, pool.length), 0);

  for (let depth = 0; depth < maxDepth; depth++) {
    for (const pool of pools) {
      const claim = pool[depth];
      if (!claim) continue;
      const key = claim.text.trim().toLowerCase();
      const existing = byText.get(key);
      if (existing) {
        if (!existing.citations.some((c) => c.url === claim.citation.url)) {
          existing.citations.push(claim.citation);
        }
        continue;
      }
      const point: ReaderAnswerSummaryPoint = {
        text: claim.text,
        citations: [claim.citation],
      };
      byText.set(key, point);
      points.push(point);
      if (points.length >= maxPoints) return points;
    }
  }

  return points;
}

function fallbackAnswerSummary(
  sections: readonly ReaderSection[],
  status: AnswerConfidence,
  language: BriefLanguage,
): ReaderAnswerSummary {
  const active = sections.filter(
    (section) => !NON_ANSWER_REASONS.has(section.reason),
  );
  const primary = active.map((section) => section.answer.shortAnswer ?? []);
  let points = collectRoundRobinClaims(primary, SUMMARY_FALLBACK_MAX_POINTS);

  if (!points.length) {
    const fallbackPools = active.map((section) => [
      ...(section.answer.context ?? []),
      ...(section.answer.timeline ?? []),
      ...(section.answer.unresolved ?? []),
    ]);
    points = collectRoundRobinClaims(
      fallbackPools,
      SUMMARY_FALLBACK_MAX_POINTS,
    );
  }

  const gap = deriveAnswerGap(sections, status, language);
  return {
    lead: plural(
      language,
      sections.length,
      catalog[language].ask.answer.summaryFallbackLead,
    ),
    points,
    fallback: true,
    ...(gap ? { gap } : {}),
  };
}

// Resolves a generated summary strictly to verified citation objects via
// synthetic claim IDs, dropping any statement lacking valid citations and
// falling back deterministically to the top verified direct-answer claims.
export function assembleAnswerSummary(
  generated: GeneratedAnswerSummary | null,
  sections: readonly ReaderSection[],
  status: AnswerConfidence,
  language: BriefLanguage,
): ReaderAnswerSummary | undefined {
  if (!shouldSummarizeAnswer(sections)) return undefined;
  if (!generated) {
    return fallbackAnswerSummary(sections, status, language);
  }

  const { citationsById } = buildAnswerSummaryCatalog(sections);
  const leadText = generated.lead?.text?.trim();
  const leadCitations = generated.lead
    ? resolveCitations(generated.lead.claimIds, citationsById)
    : [];

  const points: ReaderAnswerSummaryPoint[] = [];
  for (const point of generated.points ?? []) {
    const text = point.text?.trim();
    if (!text) continue;
    const citations = resolveCitations(point.claimIds, citationsById);
    if (!citations.length) continue;
    points.push({ text, citations });
  }

  if (!leadText || !leadCitations.length || !points.length) {
    return fallbackAnswerSummary(sections, status, language);
  }

  const gap = deriveAnswerGap(sections, status, language);
  return {
    lead: leadText,
    leadCitations,
    points,
    ...(gap ? { gap } : {}),
  };
}
