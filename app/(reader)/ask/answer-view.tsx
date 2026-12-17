import type { AskMessages } from "../../../src/i18n";
import { plural } from "../../../src/i18n";
import { countVisibleSectionClaims } from "../../../src/reader/answer-summary";
import {
  areAskFollowUpsEnabled,
  askAbstainHref,
} from "../../../src/reader/follow-up";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import styles from "./ask-reading.module.css";
import { AnswerSections, answerSummaryBadge } from "./answer-sections";
import { AnswerSummaryView, CitedSourcesStrip } from "./answer-summary";
import { AskSection, InlineDisclosure } from "./inline-disclosure";

type AnswerViewProps = {
  answer: ReaderGroupedAnswer;
  messages: AskMessages;
  // Regenerates the answer after a section could not be generated.
  retryHref?: string;
};

// Condensed Section 02 view: renders a citation-backed answer summary upfront
// with an inline disclosure revealing the deduplicated cited-sources strip and
// full per-proceeding claim breakdown. When every section abstains or fails
// (`answer.summary` is absent), renders the outcome card(s) directly with no
// summary or expand toggle.
export function AnswerView({ answer, messages, retryHref }: AnswerViewProps) {
  const abstainHref = askAbstainHref(areAskFollowUpsEnabled());
  const pageBadge = answerSummaryBadge(answer, messages);
  const claimCount = countVisibleSectionClaims(answer.sections);
  const retryAction = retryHref
    ? ({ kind: "link", href: retryHref } as const)
    : undefined;

  if (!answer.summary) {
    return (
      <AskSection
        id="answer-section"
        className={styles.answerSection}
        eyebrow={messages.answer.section}
        title={messages.answer.heading}
        titleId="answer-heading"
        badge={pageBadge ?? undefined}
      >
        <AnswerSections
          answer={answer}
          messages={messages}
          baseHeadingLevel={3}
          sectionElement="article"
          abstainHref={abstainHref}
          retry={retryAction}
        />
      </AskSection>
    );
  }

  return (
    <InlineDisclosure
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
      summary={
        <AnswerSummaryView
          summary={answer.summary}
          messages={messages}
          retryHref={retryHref}
        />
      }
      expandLabel={plural(
        answer.language,
        answer.sections.length,
        messages.answer.showBreakdown,
      )}
      collapseLabel={plural(
        answer.language,
        answer.sections.length,
        messages.answer.hideBreakdown,
      )}
    >
      {answer.citedSources?.length ? (
        <CitedSourcesStrip
          sources={answer.citedSources}
          language={answer.language}
          messages={messages}
        />
      ) : null}
      <AnswerSections
        answer={answer}
        messages={messages}
        baseHeadingLevel={3}
        sectionElement="article"
        abstainHref={abstainHref}
        retry={retryAction}
      />
    </InlineDisclosure>
  );
}
