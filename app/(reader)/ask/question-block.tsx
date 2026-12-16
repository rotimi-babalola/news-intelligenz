import Link from "next/link";
import type { ReactNode } from "react";
import type { AskMessages, Locale } from "../../../src/i18n";
import { format, plural } from "../../../src/i18n";
import styles from "./ask.module.css";
import { AskFocus } from "./ask-focus";
import { CopyLink } from "./copy-link";
import { HomeLink } from "./home-link";
import { ArrowLeft } from "../../_components/icons";
import { QuestionTransition } from "../_components/question-transition";

export function QuestionContextLoading({
  messages,
}: {
  messages: AskMessages;
}) {
  return (
    <p className={styles.contextLine}>
      {messages.answerLanguage} ·{" "}
      <span className={styles.contextSkeleton} aria-hidden="true" />
      <span className={styles.srOnly}>{messages.loading.context}</span>
    </p>
  );
}

export function QuestionContextSummary({
  language,
  messages,
  matched,
  shown,
  showAllHref,
  showTopHref,
  defaultCount,
}: {
  language: Locale;
  messages: AskMessages;
  matched: number;
  shown: number;
  showAllHref?: string;
  showTopHref?: string;
  defaultCount?: number;
}) {
  const count =
    shown < matched
      ? format(plural(language, shown, messages.showing), { matched })
      : plural(language, shown, messages.answering);

  return (
    <p className={styles.contextLine}>
      {messages.answerLanguage} · {count}
      {showAllHref ? (
        <>
          {" · "}
          <Link className={styles.showAll} href={showAllHref}>
            {format(messages.showAll, { count: matched })}
          </Link>
        </>
      ) : showTopHref && defaultCount ? (
        <>
          {" · "}
          <Link className={styles.showAll} href={showTopHref}>
            {plural(language, defaultCount, messages.showTop)}
          </Link>
        </>
      ) : null}
    </p>
  );
}

type QuestionBlockProps = {
  question: string;
  questionLanguage: Locale;
  language: Locale;
  messages: AskMessages;
  matched?: number;
  shown?: number;
  copyHref?: string;
  // Present when the question matched more proceedings than the reading cap.
  showAllHref?: string;
  // Custom streamed context slot used by /ask while proceeding selection resolves.
  contextLine?: ReactNode;
  // Renders a stable context placeholder while /ask selection is loading.
  loading?: boolean;
  // The short AI notice under the answer count; the home modal carries the full copy.
  disclaimer?: string;
  // Fixtures render illustrative records; the production page never does.
  example?: boolean;
  // Why the fixture exists, shown only with the example banner.
  exampleNote?: string;
};

export function QuestionBlock({
  question,
  questionLanguage,
  language,
  messages,
  matched = 0,
  shown = 0,
  copyHref,
  showAllHref,
  contextLine,
  loading = false,
  disclaimer,
  example = false,
  exampleNote,
}: QuestionBlockProps) {
  const renderedContext =
    contextLine !== undefined ? (
      contextLine
    ) : loading ? (
      <QuestionContextLoading messages={messages} />
    ) : shown > 0 ? (
      <QuestionContextSummary
        language={language}
        messages={messages}
        matched={matched}
        shown={shown}
        showAllHref={showAllHref}
      />
    ) : null;

  return (
    <section className={styles.question} aria-labelledby="question-heading">
      <HomeLink className={styles.back}>
        <ArrowLeft className={styles.icon} />
        {messages.back}
      </HomeLink>
      {example ? <p className={styles.example}>{messages.example}</p> : null}
      {exampleNote ? <p className={styles.example}>{exampleNote}</p> : null}
      <p className={styles.eyebrow}>{messages.questionLabel}</p>
      <QuestionTransition>
        <h1
          id="question-heading"
          className={styles.questionTitle}
          lang={questionLanguage}
          tabIndex={-1}
        >
          {question}
        </h1>
      </QuestionTransition>
      <AskFocus targetId="question-heading" />
      {renderedContext ? (
        <div className={styles.context}>
          {renderedContext}
          {copyHref ? (
            <CopyLink href={copyHref} messages={messages.copy} />
          ) : null}
        </div>
      ) : null}
      {disclaimer ? (
        <p className={styles.disclaimerSummary}>{disclaimer}</p>
      ) : null}
    </section>
  );
}
