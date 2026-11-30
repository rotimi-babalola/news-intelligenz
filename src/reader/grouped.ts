import { limitationFor, type buildBrief } from "../dip/explain/brief";
import type {
  AnswerConfidence,
  BriefLanguage,
  Dossier,
} from "../dip/explain/types";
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

export function toReaderProceeding(dossier: Dossier): ReaderProceeding {
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: dossier.type,
    deliberationState: dossier.deliberationState,
    lastActivity: dossier.lastActivity,
  };
}

export function groupedAnswer(
  language: BriefLanguage,
  items: Array<{ proceeding: ReaderProceeding; brief: Brief }>,
): ReaderGroupedAnswer {
  // A source cited by an earlier, stronger section is shown once, under that
  // section. Claims inside one section stay together: readerAnswer already
  // removed repeats, and one page can hold several distinct facts.
  const cited = new Set<string>();
  const sections = items.flatMap(({ proceeding, brief }) => {
    const answer = readerAnswer(brief);
    const keep = (claims: ReaderClaim[] | undefined) =>
      (claims ?? []).filter((claim) => !cited.has(claim.citation.url));
    const shortAnswer = keep(answer.shortAnswer);
    const context = keep(answer.context);
    const timeline = keep(answer.timeline);
    if (!shortAnswer.length && !context.length && !timeline.length) return [];
    for (const claim of [...shortAnswer, ...context, ...timeline])
      cited.add(claim.citation.url);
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
