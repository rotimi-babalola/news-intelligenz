import type { RefObject } from "react";
import {
  format,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import { AnswerBody } from "./answer-body";
import styles from "./ask.module.css";
import reading from "./ask-reading.module.css";
import type { FollowUpTurn as FollowUpTurnData } from "./follow-up-state";
import { Outcome, presentationFor } from "./outcome";

type FollowUpTurnProps = {
  turn: FollowUpTurnData;
  index: number;
  pinnedCount: number;
  language: Locale;
  messages: AskMessages;
  headingRef?: RefObject<HTMLHeadingElement | null>;
};

// One resolved follow-up turn with its own fresh citations and limitation state.
export function FollowUpTurn({
  turn,
  index,
  pinnedCount,
  language,
  messages,
  headingRef,
}: FollowUpTurnProps) {
  const { answer, declinedCandidate } = turn;
  const [first] = answer.sections;
  const uniform =
    first !== undefined &&
    answer.sections.every((section) => section.reason === first.reason);
  const turnBadge =
    uniform &&
    answer.status === "partial" &&
    presentationFor(first.reason).showsPagePartialBadge
      ? messages.answer.badges.partial
      : null;
  const grouped = answer.sections.length > 1;

  return (
    <article
      className={styles.followUpTurn}
      aria-labelledby={`follow-up-turn-${turn.id}`}
    >
      <header className={styles.followUpTurnHeader}>
        <div>
          <p className={styles.eyebrow}>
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

      {answer.sections.length ? (
        answer.sections.map((section) => {
          const badgeKey = uniform
            ? null
            : presentationFor(section.reason).sectionBadge;
          const sectionBadge = badgeKey
            ? messages.answer.badges[badgeKey]
            : null;
          return (
            <div key={section.proceeding.apiId} className={reading.answerBody}>
              {grouped ? (
                <header className={reading.answerProceeding}>
                  <h4 className={reading.answerProceedingTitle} lang="de">
                    {section.proceeding.title ?? section.proceeding.apiId}
                  </h4>
                  {sectionBadge ? (
                    <span className={reading.badge}>{sectionBadge}</span>
                  ) : null}
                </header>
              ) : null}

              <AnswerBody
                answer={section.answer}
                reason={section.reason}
                messages={messages}
                documentUrl={section.proceeding.documentUrl}
                grouped={grouped}
              />
            </div>
          );
        })
      ) : (
        <Outcome
          reason="abstain"
          messages={messages}
          actionHref="#follow-up-question"
          headingLevel={4}
        />
      )}

      <p className={reading.boundary}>{messages.answer.boundary}</p>
    </article>
  );
}
