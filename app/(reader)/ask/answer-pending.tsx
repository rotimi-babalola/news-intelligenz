import type { AskMessages } from "../../../src/i18n";
import styles from "./ask-reading.module.css";
import { CollapsibleSection } from "./collapsible-section";

type AnswerPendingProps = {
  messages: AskMessages;
  // A retry reloads the page; the same boundary then announces the retry
  // instead of the first attempt.
  retrying?: boolean;
};

export function AnswerPending({
  messages,
  retrying = false,
}: AnswerPendingProps) {
  return (
    <CollapsibleSection
      id="answer-section"
      className={styles.answerSection}
      eyebrow={messages.pending.section}
      scrollLabel={messages.answer.scrollLabel}
      collapseLabel={messages.actions.collapse}
      expandLabel={messages.actions.expand}
      bodyScroll={false}
    >
      <div
        className={styles.pending}
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <h2 className={styles.pendingTitle}>
          {retrying
            ? messages.pending.retryingHeading
            : messages.pending.heading}
        </h2>
        <p className={styles.pendingBody}>
          {retrying ? messages.pending.retryingBody : messages.pending.body}
        </p>
        <div className={styles.progress} aria-hidden="true">
          <span className={styles.progressBar} />
        </div>
      </div>
    </CollapsibleSection>
  );
}
