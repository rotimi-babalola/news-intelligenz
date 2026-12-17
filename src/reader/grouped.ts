import {
  limitationFor,
  type AnswerConfidence,
  type BriefLanguage,
  type Dossier,
  type GeneratedAnswerSummary,
  type ProceedingBrief,
} from "../dip/explain/index";
import { readerAnswer, type ReaderAnswer } from "./answer";
import {
  assembleAnswerSummary,
  collectCitedSources,
  type ReaderAnswerSummary,
  type ReaderCitedSource,
} from "./answer-summary";
import {
  localizeDeliberationState,
  localizeProceedingType,
  localizeStepLabel,
  type LocalizedLabel,
} from "./dip-labels";
import { sectionDocumentUrl } from "./dossier";

// The reader-facing outcome of one section. Order in the union is reading
// order, not precedence; sectionReason holds the precedence. `generation_failed`
// and `provider_busy` are produced when brief generation fails.
export type SectionReason =
  | "answered"
  | "partial"
  | "missing_fact"
  | "unprocessed_document"
  | "unknown_stage"
  | "generation_failed"
  | "provider_busy"
  | "abstain";

type DerivedSectionReason = Exclude<
  SectionReason,
  "generation_failed" | "provider_busy"
>;

export type GeneratedSection =
  | { dossier: Dossier; brief: ProceedingBrief }
  | {
      dossier: Dossier;
      brief: null;
      failure: "generation_failed" | "provider_busy";
    };

export type ReaderProceeding = {
  apiId: string;
  // The DIP title is German until a reviewed translation exists.
  title: string | null;
  type: string | null;
  // Set when `type` is the stored German rather than a glossary translation.
  typeLang?: "de";
  deliberationState: string | null;
  lastActivity: string | null;
  // Source view of the referenced document when one exists.
  documentUrl?: string;
};

export type ReaderSection = {
  proceeding: ReaderProceeding;
  // Why this section is incomplete. "answered" is the only reason that needs no
  // note; every other one renders copy.
  reason: SectionReason;
  answer: ReaderAnswer;
};

// One answer covering several proceedings. Each section is the existing reader
// answer for its own brief; nothing is paraphrased across sections. A matched
// proceeding keeps its section even when generation failed or left it empty, so
// the page can say why instead of silently shrinking the set.
export type ReaderGroupedAnswer = {
  language: BriefLanguage;
  status: AnswerConfidence;
  // Proceedings above the evidence floor, before the reading-length cap. The
  // page states this; it never equals the number of sections rendered.
  matched: number;
  sections: ReaderSection[];
  limitation: string | null;
  // Condensed cited answer summary synthesized strictly from verified claims.
  summary?: ReaderAnswerSummary;
  // Deduplicated cited parliamentary documents/pages and steps across sections.
  citedSources?: ReaderCitedSource[];
};

export type ReaderSectionInput =
  | {
      proceeding: ReaderProceeding;
      reason: "generation_failed" | "provider_busy";
    }
  | {
      proceeding: ReaderProceeding;
      reason: DerivedSectionReason;
      brief: ProceedingBrief;
      // Step id to the short label a citation chip shows and optional German tag.
      stepLabels?: Record<string, LocalizedLabel>;
    };

// The first gap a reader can act on wins: document text missing from the
// evidence outranks a prose limitation, and a named missing fact outranks a
// bare "partial". A stage the record does not document is its own outcome,
// because "the stage is not recorded" is different from "the answer is
// incomplete".
function sectionReason(
  dossier: Dossier,
  brief: ProceedingBrief,
): DerivedSectionReason {
  const claimCount = Object.values(brief.claims).reduce(
    (sum, claims) => sum + claims.length,
    0,
  );
  if (brief.answerConfidence === "abstain" || claimCount === 0)
    return "abstain";
  if (dossier.hasDocumentReference && !dossier.hasPageEvidence)
    return "unprocessed_document";
  if (!dossier.deliberationState && brief.claims.stage.length === 0)
    return "unknown_stage";
  if (brief.missing.length > 0) return "missing_fact";
  if (brief.answerConfidence === "partial") return "partial";
  return "answered";
}

export function toReaderProceeding(
  dossier: Dossier,
  language: BriefLanguage,
): ReaderProceeding {
  const type = localizeProceedingType(dossier.type, language);
  const stage = localizeDeliberationState(dossier.deliberationState, language);
  const documentUrl = sectionDocumentUrl(dossier);
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: type?.text ?? null,
    ...(type?.lang ? { typeLang: type.lang } : {}),
    deliberationState: stage?.text ?? null,
    lastActivity: dossier.lastActivity,
    ...(documentUrl ? { documentUrl } : {}),
  };
}

export function toSectionInput(
  section: GeneratedSection,
  language: BriefLanguage,
): ReaderSectionInput {
  const proceeding = toReaderProceeding(section.dossier, language);
  if (!section.brief) return { proceeding, reason: section.failure };
  const { dossier, brief } = section;
  const stepLabels: Record<string, LocalizedLabel> = {};
  for (const step of dossier.steps) {
    const localized = localizeStepLabel(step.label || step.title, language);
    if (localized) stepLabels[step.apiId] = localized;
  }
  return {
    proceeding,
    brief,
    stepLabels,
    reason: sectionReason(dossier, brief),
  };
}

export function groupedAnswer(
  language: BriefLanguage,
  items: ReaderSectionInput[],
  matched: number,
  generatedSummary: GeneratedAnswerSummary | null = null,
): ReaderGroupedAnswer {
  // No cross-section deduplication: each section is labelled with its own
  // proceeding, so a source both proceedings cite belongs under both. Only
  // repeats inside one brief are dropped, by readerAnswer.
  const sections = items.map((item) => ({
    proceeding: item.proceeding,
    reason: item.reason,
    answer:
      "brief" in item
        ? readerAnswer(
            item.brief,
            item.stepLabels,
            item.proceeding.type,
            item.proceeding.typeLang,
          )
        : { language, status: "abstain" as const, limitation: null },
  }));
  const status: AnswerConfidence = !sections.length
    ? "abstain"
    : sections.every(
          (section) =>
            section.answer.status === "supported" &&
            section.reason === "answered",
        )
      ? "supported"
      : "partial";
  const summary = assembleAnswerSummary(
    generatedSummary,
    sections,
    status,
    language,
  );
  const citedSources = collectCitedSources(sections);
  return {
    language,
    status,
    matched,
    sections,
    limitation: status === "supported" ? null : limitationFor(language, status),
    ...(summary ? { summary } : {}),
    ...(citedSources.length ? { citedSources } : {}),
  };
}
