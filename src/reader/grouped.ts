import { limitationFor, type buildBrief } from "../dip/explain/brief";
import type {
  AnswerConfidence,
  BriefLanguage,
  Dossier,
} from "../dip/explain/types";
import { readerAnswer, type ReaderAnswer } from "./answer";
import {
  deliberationStateLabel,
  isProceedingTypeTranslated,
  proceedingTypeLabel,
} from "./dip-labels";
import type { DerivedSectionReason, SectionReason } from "./reason";

type Brief = ReturnType<typeof buildBrief>;

export type ReaderProceeding = {
  apiId: string;
  // The DIP title is German until a reviewed translation exists.
  title: string | null;
  type: string | null;
  // Set when `type` is the stored German rather than a glossary translation.
  typeLang?: "de";
  deliberationState: string | null;
  lastActivity: string | null;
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
};

export type ReaderSectionInput =
  | {
      proceeding: ReaderProceeding;
      reason: "generation_failed" | "provider_busy";
    }
  | {
      proceeding: ReaderProceeding;
      reason: DerivedSectionReason;
      brief: Brief;
      // Step id to the short label a citation chip shows and whether it was
      // translated from the stored German.
      stepLabels?: Record<string, { text: string; translated: boolean }>;
    };

export function toReaderProceeding(
  dossier: Dossier,
  language: BriefLanguage,
): ReaderProceeding {
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: proceedingTypeLabel(dossier.type, language),
    typeLang: isProceedingTypeTranslated(dossier.type, language)
      ? undefined
      : "de",
    deliberationState: deliberationStateLabel(
      dossier.deliberationState,
      language,
    ),
    lastActivity: dossier.lastActivity,
  };
}

export function groupedAnswer(
  language: BriefLanguage,
  items: ReaderSectionInput[],
  matched: number,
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
    : sections.every((section) => section.answer.status === "supported")
      ? "supported"
      : "partial";
  return {
    language,
    status,
    matched,
    sections,
    limitation: status === "supported" ? null : limitationFor(language, status),
  };
}
