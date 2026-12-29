import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import styles from "./ask-reading.module.css";
import { AskSection } from "./inline-disclosure";

type AnswerFailedProps = {
  messages: AskMessages;
  retryHref: string;
};

export function AnswerFailed({ messages, retryHref }: AnswerFailedProps) {
  return (
    <AskSection id="answer-section" className={styles.answerSection}>
      <div className={styles.outcome} role="alert">
        <h2 className={styles.outcomeTitle}>{messages.failed.heading}</h2>
        <p className={styles.outcomeBody}>{messages.failed.body}</p>
        <Link className={styles.outcomeAction} href={retryHref}>
          {messages.retry}
        </Link>
      </div>
    </AskSection>
  );
}
