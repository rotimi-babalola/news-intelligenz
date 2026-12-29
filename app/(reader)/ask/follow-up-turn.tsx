import type { RefObject } from "react";
import {
  format,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import { AnswerSections, answerSummaryBadge } from "./answer-sections";
import styles from "./ask.module.css";
import reading from "./ask-reading.module.css";
import type { FollowUpTurn as FollowUpTurnData } from "./follow-up-state";

type FollowUpTurnProps = {
  turn: FollowUpTurnData;
  index: number;
  pinnedCount: number;
  language: Locale;
  messages: AskMessages;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onRetry: (turnId: number) => void;
  retryDisabled?: boolean;
};

// One resolved follow-up turn with its own fresh citations and limitation state.
export function FollowUpTurn({
  turn,
  index,
  pinnedCount,
  language,
  messages,
  headingRef,
  onRetry,
  retryDisabled = false,
}: FollowUpTurnProps) {
  const { answer, declinedCandidate } = turn;
  const turnBadge = answerSummaryBadge(answer, messages);

  return (
    <article
      className={styles.followUpTurn}
      aria-labelledby={`follow-up-turn-${turn.id}`}
    >
      <header className={styles.followUpTurnHeader}>
        <div>
          <p className={styles.turnLabel}>
            {format(messages.followUp.turnLabel, { number: index + 1 })}
          </p>
          <h3
            id={`follow-up-turn-${turn.id}`}
            ref={headingRef}
            tabIndex={-1}
            className={styles.followUpTurnQuestion}
          >
            {turn.question}
          </h3>
        </div>
        {turnBadge ? <span className={reading.badge}>{turnBadge}</span> : null}
      </header>

      {declinedCandidate ? (
        <p className={styles.declinedNote} role="note">
          {format(
            plural(language, pinnedCount, messages.followUp.declinedReason),
            { title: declinedCandidate.title ?? declinedCandidate.apiId },
          )}
        </p>
      ) : null}

      <AnswerSections
        answer={answer}
        messages={messages}
        baseHeadingLevel={4}
        sectionElement="div"
        abstainHref="#follow-up-question"
        retry={{
          kind: "button",
          onClick: () => onRetry(turn.id),
          disabled: retryDisabled,
        }}
        showProceedingTitle={pinnedCount > 1}
      />
    </article>
  );
}
