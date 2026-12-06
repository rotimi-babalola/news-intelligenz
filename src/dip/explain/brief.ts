import {
  sections,
  type AnswerConfidence,
  type BriefLanguage,
  type Claims,
  type Dossier,
  type ProceedingBrief,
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

export function orphanBrief(
  dossier: Dossier,
  language: BriefLanguage,
  question: string,
): ProceedingBrief {
  // An orphan step timeline has no proceeding to explain, so it can only
  // abstain; never present those steps as an answer.
  return {
    ...buildBrief(
      dossier,
      language,
      question,
      {
        answer: [],
        matter: [],
        stage: [],
        steps: [],
        documents: [],
        unresolved: [],
      },
      [],
    ),
    qualification:
      language === "en"
        ? "The proceeding record for this timeline is missing; no explainer can be offered."
        : "Der Vorgang zu dieser Chronologie fehlt; es kann keine Erläuterung angeboten werden.",
  };
}

export function buildBrief(
  dossier: Dossier,
  language: BriefLanguage,
  question: string,
  claims: Claims,
  missing: string[],
): ProceedingBrief {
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
