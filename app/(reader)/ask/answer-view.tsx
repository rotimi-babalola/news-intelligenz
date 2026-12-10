import type { AskMessages } from "../../../src/i18n";
import { plural } from "../../../src/i18n";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import styles from "./ask-reading.module.css";
import { AnswerSections, answerSummaryBadge } from "./answer-sections";
import { CollapsibleSection } from "./collapsible-section";

type AnswerViewProps = {
  answer: ReaderGroupedAnswer;
  messages: AskMessages;
  // Regenerates the answer after a section could not be generated.
  retryHref?: string;
};

// The cited answer as a reading stream. With one proceeding it is the design's
// page; with several, the same blocks repeat under the proceeding title so a
// mixed set never collapses into one page-wide badge.
export function AnswerView({ answer, messages, retryHref }: AnswerViewProps) {
  const pageBadge = answerSummaryBadge(answer, messages);
  const claimCount = answer.sections.reduce(
    (total, section) =>
      total +
      (section.answer.shortAnswer?.length ?? 0) +
      (section.answer.context?.length ?? 0) +
      (section.answer.timeline?.length ?? 0) +
      (section.answer.unresolved?.length ?? 0),
    0,
  );

  return (
    <CollapsibleSection
      id="answer-section"
      className={styles.answerSection}
      eyebrow={messages.answer.section}
      title={messages.answer.heading}
      titleId="answer-heading"
      meta={
        claimCount
          ? plural(answer.language, claimCount, messages.answer.claims)
          : undefined
      }
      badge={pageBadge ?? undefined}
      scrollLabel={messages.answer.scrollLabel}
      moreLabel={messages.answer.more}
      collapseLabel={messages.actions.collapse}
      expandLabel={messages.actions.expand}
    >
      <AnswerSections
        answer={answer}
        messages={messages}
        baseHeadingLevel={3}
        sectionElement="article"
        abstainHref="#follow-up"
        retry={retryHref ? { kind: "link", href: retryHref } : undefined}
      />
    </CollapsibleSection>
  );
}
