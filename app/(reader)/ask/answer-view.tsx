import type { AskMessages } from "../../../src/i18n";
import { plural } from "../../../src/i18n";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import type { SectionReason } from "../../../src/reader/reason";
import styles from "./ask-reading.module.css";
import { AnswerBody } from "./answer-body";
import { CollapsibleSection } from "./collapsible-section";
import { Outcome } from "./outcome";

type AnswerViewProps = {
  answer: ReaderGroupedAnswer;
  messages: AskMessages;
  // Where to check the original document when its text was not available, per
  // proceeding.
  documentUrls?: Record<string, string | undefined>;
  // Regenerates the answer after a section could not be generated.
  retryHref?: string;
};

function badgeFor(reason: SectionReason, messages: AskMessages) {
  if (reason === "answered" || reason === "abstain") return null;
  return messages.answer.badges[reason];
}

// The cited answer as a reading stream. With one proceeding it is the design's
// page; with several, the same blocks repeat under the proceeding title so a
// mixed set never collapses into one page-wide badge.
export function AnswerView({
  answer,
  messages,
  documentUrls = {},
  retryHref,
}: AnswerViewProps) {
  const [first] = answer.sections;
  const uniform =
    first !== undefined &&
    answer.sections.every((section) => section.reason === first.reason);
  // The design's page badge is the answer status. Reasons become badges only
  // when a multi-proceeding page mixes them.
  const pageBadge =
    uniform &&
    answer.status === "partial" &&
    first?.reason !== "generation_failed" &&
    first?.reason !== "provider_busy"
      ? messages.answer.badges.partial
      : null;
  const grouped = answer.sections.length > 1;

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
      {answer.sections.length ? (
        answer.sections.map((section) => {
          const sectionBadge = uniform
            ? null
            : badgeFor(section.reason, messages);
          return (
            <article
              key={section.proceeding.apiId}
              className={styles.answerBody}
            >
              {grouped ? (
                <header className={styles.answerProceeding}>
                  <h3 className={styles.answerProceedingTitle} lang="de">
                    {section.proceeding.title ?? section.proceeding.apiId}
                  </h3>
                  {sectionBadge ? (
                    <span className={styles.badge}>{sectionBadge}</span>
                  ) : null}
                </header>
              ) : null}

              <AnswerBody
                answer={section.answer}
                reason={section.reason}
                messages={messages}
                documentUrl={documentUrls[section.proceeding.apiId]}
                retryHref={retryHref}
                grouped={grouped}
              />
            </article>
          );
        })
      ) : (
        <Outcome reason="abstain" messages={messages} actionHref="#follow-up" />
      )}

      <p className={styles.boundary}>{messages.answer.boundary}</p>
    </CollapsibleSection>
  );
}
