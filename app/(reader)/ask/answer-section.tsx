import type { ReactNode } from "react";
import { sharedDatabase } from "../../../src/db";
import type { AskMessages, Locale } from "../../../src/i18n";
import type { Dossier } from "../../../src/dip/explain/types";
import { answerProceedings } from "../../../src/reader/ask";
import {
  decorateGroupedAnswer,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import { AnswerFailed } from "./answer-failed";
import { AnswerView } from "./answer-view";

type AnswerSectionProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  matched: number;
  messages: AskMessages;
  retryHref: string;
  abstainHref: string;
  sourceContext?: SourceLinkContext;
};

// The slow half of the page. It runs inside Suspense so the record has already
// flushed to the reader while the briefs generate. Shares the process-scoped
// pool with Section 01's streamed summary boundary.
export async function AnswerSection({
  question,
  language,
  dossiers,
  matched,
  messages,
  retryHref,
  abstainHref,
  sourceContext,
}: AnswerSectionProps): Promise<ReactNode> {
  try {
    const prisma = sharedDatabase();
    const answer = await answerProceedings(prisma, {
      question,
      language,
      dossiers,
      matched,
    });
    return (
      <AnswerView
        answer={decorateGroupedAnswer(answer, sourceContext)}
        messages={messages}
        retryHref={retryHref}
        abstainHref={abstainHref}
      />
    );
  } catch (cause) {
    console.error("Answer generation failed", cause);
    return <AnswerFailed messages={messages} retryHref={retryHref} />;
  }
}
