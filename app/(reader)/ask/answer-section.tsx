import type { ReactNode } from "react";
import { sharedDatabase } from "../../../src/db";
import type { AskMessages, Locale } from "../../../src/i18n";
import type { Dossier } from "../../../src/dip/explain/types";
import { answerProceedings } from "../../../src/reader/ask";
import {
  decorateGroupedAnswer,
  type AskReadingMode,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import { AnswerFailed } from "./answer-failed";
import { AnswerView } from "./answer-view";
import { SimpleAnswerFailed, SimpleAnswerView } from "./simple-answer";

type AnswerSectionProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  matched: number;
  messages: AskMessages;
  retryHref: string;
  sourceContext?: SourceLinkContext;
  mode?: AskReadingMode;
  detailedHref?: string;
};

// The slow half of the page. It runs inside Suspense so the record (or mode
// switcher) has already flushed to the reader while briefs generate. Shares the
// process-scoped pool with Section 01's streamed summary boundary.
export async function AnswerSection({
  question,
  language,
  dossiers,
  matched,
  messages,
  retryHref,
  sourceContext,
  mode = "detailed",
  detailedHref,
}: AnswerSectionProps): Promise<ReactNode> {
  try {
    const prisma = sharedDatabase();
    const answer = await answerProceedings(prisma, {
      question,
      language,
      dossiers,
      matched,
      summaryMode: mode,
    });
    const decorated = decorateGroupedAnswer(answer, sourceContext);
    if (mode === "simple") {
      return (
        <SimpleAnswerView
          answer={decorated}
          messages={messages}
          detailedHref={detailedHref ?? retryHref}
          retryHref={retryHref}
        />
      );
    }
    return (
      <AnswerView
        answer={decorated}
        messages={messages}
        retryHref={retryHref}
      />
    );
  } catch (cause) {
    console.error("Answer generation failed", cause);
    if (mode === "simple") {
      return (
        <SimpleAnswerFailed
          messages={messages}
          retryHref={retryHref}
          detailedHref={detailedHref ?? retryHref}
        />
      );
    }
    return <AnswerFailed messages={messages} retryHref={retryHref} />;
  }
}
