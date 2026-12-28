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
import { SimpleAnswerFailed, SimpleAnswerView } from "./simple-answer";

type AnswerSectionBaseProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  matched: number;
  messages: AskMessages;
  retryHref: string;
  sourceContext?: SourceLinkContext;
  onComplete?: () => void;
};

type AnswerSectionProps = AnswerSectionBaseProps &
  ({ mode: "simple"; detailedHref: string } | { mode?: "detailed" });

// The slow half of the page. It runs inside Suspense so the record (or mode
// switcher) has already flushed to the reader while briefs generate. Shares the
// process-scoped pool with Section 01's streamed summary boundary.
export async function AnswerSection(
  props: AnswerSectionProps,
): Promise<ReactNode> {
  const {
    question,
    language,
    dossiers,
    matched,
    messages,
    retryHref,
    sourceContext,
    onComplete,
  } = props;
  const summaryMode = props.mode === "simple" ? "simple" : "detailed";

  try {
    const prisma = sharedDatabase();
    const answer = await answerProceedings(prisma, {
      question,
      language,
      dossiers,
      matched,
      summaryMode,
    });
    const decorated = decorateGroupedAnswer(answer, sourceContext);
    if (props.mode === "simple") {
      return (
        <SimpleAnswerView
          answer={decorated}
          messages={messages}
          detailedHref={props.detailedHref}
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
    if (props.mode === "simple") {
      return (
        <SimpleAnswerFailed
          messages={messages}
          retryHref={retryHref}
          detailedHref={props.detailedHref}
        />
      );
    }
    return <AnswerFailed messages={messages} retryHref={retryHref} />;
  } finally {
    onComplete?.();
  }
}
