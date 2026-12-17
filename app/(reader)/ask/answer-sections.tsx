import type { AskMessages } from "../../../src/i18n";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import { AnswerBody } from "./answer-body";
import styles from "./ask-reading.module.css";
import {
  HEADING_TAG,
  Outcome,
  presentationFor,
  type HeadingLevel,
  type OutcomeAction,
} from "./outcome";

function hasUniformReasons(answer: ReaderGroupedAnswer) {
  const [first] = answer.sections;
  return (
    first !== undefined &&
    answer.sections.every((section) => section.reason === first.reason)
  );
}

// The top-level badge is the answer status. Per-section reason badges appear
// only when a multi-proceeding answer mixes reasons.
export function answerSummaryBadge(
  answer: ReaderGroupedAnswer,
  messages: AskMessages,
): string | null {
  const [first] = answer.sections;
  if (!first || !hasUniformReasons(answer)) return null;
  return answer.status === "partial" &&
    presentationFor(first.reason).showsPagePartialBadge
    ? messages.answer.badges.partial
    : null;
}

type AnswerSectionsProps = {
  answer: ReaderGroupedAnswer;
  messages: AskMessages;
  // Heading level for proceeding titles (or top-level outcomes when ungrouped).
  baseHeadingLevel: 3 | 4;
  sectionElement: "article" | "div";
  abstainHref: string;
  retry?: OutcomeAction;
  // Keeps the proceeding title visible even when only one pinned proceeding
  // cleared the follow-up floor on a multi-proceeding page.
  showProceedingTitle?: boolean;
};

// Shared grouped-answer renderer used by both the server-rendered Turn 1 answer
// and client-rendered follow-up turns so badge rules, heading hierarchy, empty
// abstention, and retry behavior stay aligned.
export function AnswerSections({
  answer,
  messages,
  baseHeadingLevel,
  sectionElement,
  abstainHref,
  retry,
  showProceedingTitle = false,
}: AnswerSectionsProps) {
  const uniform = hasUniformReasons(answer);
  const showProceedingHeader =
    answer.sections.length > 1 || showProceedingTitle;
  const Section = sectionElement;
  const ProceedingHeading = HEADING_TAG[baseHeadingLevel];
  const bodyHeadingLevel: HeadingLevel = showProceedingHeader
    ? baseHeadingLevel === 3
      ? 4
      : 5
    : baseHeadingLevel;

  return (
    <>
      {answer.sections.length ? (
        answer.sections.map((section) => {
          const badgeKey = uniform
            ? null
            : presentationFor(section.reason).sectionBadge;
          const sectionBadge = badgeKey
            ? messages.answer.badges[badgeKey]
            : null;
          return (
            <Section
              key={section.proceeding.apiId}
              className={styles.answerBody}
            >
              {showProceedingHeader ? (
                <header className={styles.answerProceeding}>
                  <ProceedingHeading
                    className={styles.answerProceedingTitle}
                    lang="de"
                  >
                    {section.proceeding.title ?? section.proceeding.apiId}
                  </ProceedingHeading>
                  {sectionBadge ? (
                    <span className={styles.badge}>{sectionBadge}</span>
                  ) : null}
                </header>
              ) : null}

              <AnswerBody
                answer={section.answer}
                reason={section.reason}
                messages={messages}
                documentUrl={section.proceeding.documentUrl}
                retry={retry}
                abstainHref={abstainHref}
                headingLevel={bodyHeadingLevel}
              />
            </Section>
          );
        })
      ) : (
        <Outcome
          reason="abstain"
          messages={messages}
          action={presentationFor("abstain", { abstainHref }).outcome?.action}
          headingLevel={baseHeadingLevel}
        />
      )}

      <p className={styles.boundary}>{messages.answer.boundary}</p>
    </>
  );
}
