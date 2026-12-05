import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { CollapsibleSection } from "./collapsible-section";
import { ArrowUpRight } from "../../_components/icons";

type AnswerFailedProps = {
  messages: AskMessages;
  retryHref: string;
};

export function AnswerFailed({ messages, retryHref }: AnswerFailedProps) {
  return (
    <CollapsibleSection
      id="answer-section"
      className={styles.answerSection}
      eyebrow={messages.failed.section}
      scrollLabel={messages.answer.scrollLabel}
      collapseLabel={messages.actions.collapse}
      expandLabel={messages.actions.expand}
      bodyScroll={false}
    >
      <div className={styles.outcome} role="alert">
        <h2 className={styles.outcomeTitle}>{messages.failed.heading}</h2>
        <p className={styles.outcomeBody}>{messages.failed.body}</p>
        <Link className={styles.outcomeAction} href={retryHref}>
          {messages.retry}
          <ArrowUpRight className={shell.icon} />
        </Link>
      </div>
    </CollapsibleSection>
  );
}
