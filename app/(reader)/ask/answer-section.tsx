import type { ReactNode } from "react";
import { database } from "../../../src/db";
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
  sourceContext?: SourceLinkContext;
};

// The slow half of the page. It runs inside Suspense so the record has already
// flushed to the reader while the briefs generate. It opens its own client: the
// page closes the selection client before this boundary runs.
export async function AnswerSection({
  question,
  language,
  dossiers,
  matched,
  messages,
  retryHref,
  sourceContext,
}: AnswerSectionProps): Promise<ReactNode> {
  const prisma = database();
  try {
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
      />
    );
  } catch (cause) {
    console.error("Answer generation failed", cause);
    return <AnswerFailed messages={messages} retryHref={retryHref} />;
  } finally {
    await prisma.$disconnect();
  }
}
