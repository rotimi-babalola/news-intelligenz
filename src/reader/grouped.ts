import { limitationFor, type buildBrief } from "../dip/explain/brief";
import type { AnswerConfidence, BriefLanguage } from "../dip/explain/types";
import { readerAnswer, type ReaderAnswer, type ReaderClaim } from "./answer";

type Brief = ReturnType<typeof buildBrief>;

export type ReaderProceeding = {
  apiId: string;
  title: string | null;
  type: string | null;
  deliberationState: string | null;
  lastActivity: string | null;
};

export type ReaderSection = {
  proceeding: ReaderProceeding;
  answer: ReaderAnswer;
};

// One answer covering several proceedings. Each section is the existing reader
// answer for its own brief; nothing is paraphrased across sections.
export type ReaderGroupedAnswer = {
  language: BriefLanguage;
  status: AnswerConfidence;
  sections: ReaderSection[];
  limitation: string | null;
};

export function groupedAnswer(
  language: BriefLanguage,
  items: Array<{ proceeding: ReaderProceeding; brief: Brief }>,
): ReaderGroupedAnswer {
  // A step or page cited by two proceedings is the same source, so it is shown
  // once, under the strongest proceeding that cited it. A section left with no
  // claims does not appear at all.
  const cited = new Set<string>();
  const dedupe = (claims: ReaderClaim[] | undefined) =>
    (claims ?? []).filter((claim) => {
      if (cited.has(claim.citation.url)) return false;
      cited.add(claim.citation.url);
      return true;
    });
  const sections = items.flatMap(({ proceeding, brief }) => {
    const answer = readerAnswer(brief);
    const shortAnswer = dedupe(answer.shortAnswer);
    const context = dedupe(answer.context);
    const timeline = dedupe(answer.timeline);
    if (!shortAnswer.length && !context.length && !timeline.length) return [];
    return [
      {
        proceeding,
        answer: {
          language: answer.language,
          status: answer.status,
          ...(shortAnswer.length ? { shortAnswer } : {}),
          ...(context.length ? { context } : {}),
          ...(timeline.length ? { timeline } : {}),
          limitation: answer.limitation,
        },
      },
    ];
  });
  const status: AnswerConfidence = !sections.length
    ? "abstain"
    : sections.every((section) => section.answer.status === "supported")
      ? "supported"
      : "partial";
  return {
    language,
    status,
    sections,
    limitation: status === "supported" ? null : limitationFor(language, status),
  };
}
