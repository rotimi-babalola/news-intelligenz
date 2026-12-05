import {
  sections,
  type AnswerConfidence,
  type BriefLanguage,
  type Claims,
  type Dossier,
} from "./types";

const qualificationMessages: Record<
  BriefLanguage,
  Record<"partial" | "abstain", string>
> = {
  en: {
    partial: "The stored evidence does not establish every part of the answer.",
    abstain: "The stored evidence does not answer this question.",
  },
  de: {
    partial: "Die gespeicherten Belege klären nicht alle Teile der Antwort.",
    abstain: "Die gespeicherten Belege beantworten diese Frage nicht.",
  },
};

export function limitationFor(
  language: BriefLanguage,
  status: Exclude<AnswerConfidence, "supported">,
) {
  return qualificationMessages[language][status];
}

export function buildBrief(
  dossier: Dossier,
  language: BriefLanguage,
  question: string,
  claims: Claims,
  missing: string[],
) {
  // The lead is additive: a brief that fills the original categories is still
  // supported when no question-facing lead survives.
  const requiredSections = sections.filter((section) => section !== "answer");
  const answered = requiredSections.filter(
    (section) => claims[section].length > 0,
  ).length;
  const answerConfidence: AnswerConfidence =
    answered === 0 && claims.answer.length === 0
      ? "abstain"
      : answered === requiredSections.length && missing.length === 0
        ? "supported"
        : "partial";
  const missingStatement =
    missing.length > 0
      ? language === "en"
        ? `The stored evidence does not contain the requested facts: ${missing.join("; ")}.`
        : `Die gespeicherten Belege enthalten die gefragten Angaben nicht: ${missing.join("; ")}.`
      : null;
  return {
    proceedingApiId: dossier.apiId,
    question,
    language,
    answerConfidence,
    retrievalRelevance: dossier.ranking.strongestEvidence,
    claims,
    missing,
    qualification:
      missingStatement ??
      (answerConfidence === "supported"
        ? null
        : qualificationMessages[language][answerConfidence]),
  };
}
