import Link from "next/link";
import type { AskMessages, Locale } from "../../../src/i18n";
import { format, plural } from "../../../src/i18n";
import styles from "./ask.module.css";
import { CopyLink } from "./copy-link";
import { ArrowLeft } from "../../_components/icons";

type QuestionBlockProps = {
  question: string;
  questionLanguage: Locale;
  language: Locale;
  messages: AskMessages;
  matched: number;
  shown: number;
  copyHref?: string;
  // Present when the question matched more proceedings than the reading cap.
  showAllHref?: string;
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
  matched,
  shown,
  copyHref,
  showAllHref,
  disclaimer,
  example = false,
  exampleNote,
}: QuestionBlockProps) {
  const count =
    shown < matched
      ? format(plural(language, shown, messages.showing), { matched })
      : plural(language, shown, messages.answering);

  return (
    <section className={styles.question} aria-labelledby="question-heading">
      <Link className={styles.back} href="/">
        <ArrowLeft className={styles.icon} />
        {messages.back}
      </Link>
      {example ? <p className={styles.example}>{messages.example}</p> : null}
      {exampleNote ? <p className={styles.example}>{exampleNote}</p> : null}
      <p className={styles.eyebrow}>{messages.questionLabel}</p>
      <h1
        id="question-heading"
        className={styles.questionTitle}
        lang={questionLanguage}
        tabIndex={-1}
      >
        {question}
      </h1>
      {shown > 0 ? (
        <div className={styles.context}>
          <p className={styles.contextLine}>
            {messages.answerLanguage} · {count}
            {showAllHref ? (
              <>
                {" · "}
                <Link className={styles.showAll} href={showAllHref}>
                  {format(messages.showAll, { count: matched })}
                </Link>
              </>
            ) : null}
          </p>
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
