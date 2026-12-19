import { SIMPLE_SUMMARY_FALLBACK_MAX_POINTS } from "../dip/constants";
import {
  validateSimpleSummaryResponse,
  type AnswerConfidence,
  type BriefLanguage,
  type GeneratedSimpleSummary,
  type SimpleSummaryProceedingRecord,
} from "../dip/explain/index";
import { format, formatDate, messages as catalog, plural } from "../i18n/index";
import type { ReaderCitation } from "./answer";
import {
  buildAnswerSummaryCatalog,
  collectCitedSources,
  collectRoundRobinClaims,
  deriveAnswerGap,
  NON_ANSWER_REASONS,
  resolveCitations,
  shouldSummarizeAnswer,
  type ReaderAnswerGap,
  type ReaderCitedSource,
} from "./answer-summary";
import type { ReaderGroupedAnswer, ReaderSection } from "./grouped";

type ReaderSimpleSummaryPoint = {
  text: string;
  citations: ReaderCitation[];
};

export type ReaderSimpleSummary = {
  lead: string;
  // Present on model-synthesized summaries; omitted on deterministic fallback lead.
  leadCitations?: ReaderCitation[];
  points: ReaderSimpleSummaryPoint[];
  statusLine: string;
  statusCitations?: ReaderCitation[];
  sources: ReaderCitedSource[];
  recordCount: number;
  fallback?: boolean;
  gap?: ReaderAnswerGap;
};

const MAX_LISTED_STATUS_VALUES = 3;

function uniqueNonEmpty(values: readonly (string | null)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

// Builds compact localized proceeding metadata records for the simple summary
// prompt and snapshot fingerprint from already-localized grouped sections.
export function buildSimpleSummaryProceedings(
  sections: readonly ReaderSection[],
): SimpleSummaryProceedingRecord[] {
  return sections.map(({ proceeding }) => ({
    proceedingApiId: proceeding.apiId,
    title: proceeding.title,
    type: proceeding.type,
    deliberationState: proceeding.deliberationState,
    lastActivity: proceeding.lastActivity,
  }));
}

// Builds a deterministic localized plain-language parliamentary status line
// from stored localized proceeding metadata, never inventing enacted-law status.
function buildDeterministicStatusLine(
  sections: readonly ReaderSection[],
  language: BriefLanguage,
): string {
  const copy = catalog[language].ask.simple;
  if (sections.length === 1) {
    const {
      type,
      deliberationState: stage,
      lastActivity,
    } = sections[0]!.proceeding;
    const date = lastActivity ? formatDate(lastActivity, language) : null;
    if (type && stage && date) {
      return format(copy.statusSingleTypeStageDate, { type, stage, date });
    }
    if (type && stage) {
      return format(copy.statusSingleTypeStage, { type, stage });
    }
    if (stage && date) {
      return format(copy.statusSingleStageDate, { stage, date });
    }
    if (stage) {
      return format(copy.statusSingleStage, { stage });
    }
    if (type) {
      return format(copy.statusSingleTypeNoStage, { type });
    }
    return copy.statusSingleUnknown;
  }

  const stages = uniqueNonEmpty(
    sections.map((section) => section.proceeding.deliberationState),
  );
  if (stages.length) {
    return format(copy.statusManyStages, {
      count: sections.length,
      stages: stages.slice(0, MAX_LISTED_STATUS_VALUES).join(", "),
    });
  }

  const types = uniqueNonEmpty(
    sections.map((section) => section.proceeding.type),
  );
  if (types.length) {
    return format(copy.statusManyTypes, {
      count: sections.length,
      types: types.slice(0, MAX_LISTED_STATUS_VALUES).join(", "),
    });
  }

  return format(copy.statusManyUnknown, { count: sections.length });
}

function fallbackSimpleSummary(
  sections: readonly ReaderSection[],
  status: AnswerConfidence,
  language: BriefLanguage,
  sources: ReaderCitedSource[],
): ReaderSimpleSummary {
  const active = sections.filter(
    (section) => !NON_ANSWER_REASONS.has(section.reason),
  );
  const primary = active.map((section) => section.answer.shortAnswer ?? []);
  let points = collectRoundRobinClaims(
    primary,
    SIMPLE_SUMMARY_FALLBACK_MAX_POINTS,
  );

  if (!points.length) {
    const fallbackPools = active.map((section) => [
      ...(section.answer.context ?? []),
      ...(section.answer.timeline ?? []),
      ...(section.answer.unresolved ?? []),
    ]);
    points = collectRoundRobinClaims(
      fallbackPools,
      SIMPLE_SUMMARY_FALLBACK_MAX_POINTS,
    );
  }

  const gap = deriveAnswerGap(sections, status, language);
  return {
    lead: plural(
      language,
      sections.length,
      catalog[language].ask.simple.fallbackLead,
    ),
    points,
    statusLine: buildDeterministicStatusLine(sections, language),
    sources,
    recordCount: sections.length,
    fallback: true,
    ...(gap ? { gap } : {}),
  };
}

function assembleSimpleSummary(
  generated: GeneratedSimpleSummary | null,
  sections: readonly ReaderSection[],
  status: AnswerConfidence,
  language: BriefLanguage,
  sources: ReaderCitedSource[],
  existingCitationsById?: ReadonlyMap<string, ReaderCitation>,
): ReaderSimpleSummary | undefined {
  if (!shouldSummarizeAnswer(sections)) return undefined;
  if (!generated) {
    return fallbackSimpleSummary(sections, status, language, sources);
  }

  const citationsById =
    existingCitationsById ?? buildAnswerSummaryCatalog(sections).citationsById;
  const validated = validateSimpleSummaryResponse(generated, [
    ...citationsById.keys(),
  ]);
  if (!validated) {
    return fallbackSimpleSummary(sections, status, language, sources);
  }

  const leadCitations = resolveCitations(
    validated.lead.claimIds,
    citationsById,
  );

  const points: ReaderSimpleSummaryPoint[] = [];
  for (const point of validated.points) {
    const citations = resolveCitations(point.claimIds, citationsById);
    if (!citations.length) continue;
    points.push({ text: point.text, citations });
  }

  if (!leadCitations.length || !points.length) {
    return fallbackSimpleSummary(sections, status, language, sources);
  }

  const statusCitations = validated.statusNote
    ? resolveCitations(validated.statusNote.claimIds, citationsById)
    : [];
  const hasGroundedStatus = Boolean(
    validated.statusNote && statusCitations.length,
  );
  const statusLine = hasGroundedStatus
    ? validated.statusNote!.text
    : buildDeterministicStatusLine(sections, language);

  const gap = deriveAnswerGap(sections, status, language);
  return {
    lead: validated.lead.text,
    leadCitations,
    points,
    statusLine,
    ...(hasGroundedStatus ? { statusCitations } : {}),
    sources,
    recordCount: sections.length,
    ...(gap ? { gap } : {}),
  };
}

// Attaches the unified Simple mode summary and deduplicated cited-sources list
// to a grouped reader answer in one pass.
export function withSimpleSummary(
  answer: ReaderGroupedAnswer,
  generated: GeneratedSimpleSummary | null,
  citationsById?: ReadonlyMap<string, ReaderCitation>,
): ReaderGroupedAnswer {
  const citedSources = collectCitedSources(answer.sections);
  const simpleSummary = assembleSimpleSummary(
    generated,
    answer.sections,
    answer.status,
    answer.language,
    citedSources,
    citationsById,
  );
  return {
    ...answer,
    ...(simpleSummary ? { simpleSummary } : {}),
    ...(citedSources.length ? { citedSources } : {}),
  };
}
