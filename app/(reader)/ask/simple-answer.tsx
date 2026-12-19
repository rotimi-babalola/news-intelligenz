import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import { plural } from "../../../src/i18n";
import {
  areAskFollowUpsEnabled,
  askAbstainHref,
} from "../../../src/reader/follow-up";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import { ArrowUpRight } from "../../_components/icons";
import { AnswerSections } from "./answer-sections";
import { disambiguateLabels } from "./answer-summary";
import shell from "./ask.module.css";
import styles from "./simple-answer.module.css";

type SimpleAnswerPendingProps = {
  messages: AskMessages;
  retrying?: boolean;
};

export function SimpleAnswerPending({
  messages,
  retrying = false,
}: SimpleAnswerPendingProps) {
  return (
    <section id="answer-section" className={styles.card}>
      <div role="status" aria-live="polite" aria-busy="true">
        <h2 className={styles.pendingTitle}>
          {retrying
            ? messages.simple.retryingHeading
            : messages.simple.pendingHeading}
        </h2>
        <p className={styles.pendingBody}>
          {retrying
            ? messages.simple.retryingBody
            : messages.simple.pendingBody}
        </p>
        <div className={styles.progress} aria-hidden="true">
          <span className={styles.progressBar} />
        </div>
      </div>
    </section>
  );
}

type SimpleAnswerFailedProps = {
  messages: AskMessages;
  retryHref: string;
  detailedHref: string;
};

export function SimpleAnswerFailed({
  messages,
  retryHref,
  detailedHref,
}: SimpleAnswerFailedProps) {
  return (
    <section id="answer-section" className={styles.card}>
      <div role="alert">
        <h2 className={styles.pendingTitle}>{messages.simple.failedHeading}</h2>
        <p className={styles.pendingBody}>{messages.simple.failedBody}</p>
        <div className={styles.failedActions}>
          <Link className={styles.actionLink} href={retryHref}>
            <span>{messages.retry}</span>
            <ArrowUpRight className={shell.icon} />
          </Link>
          <Link className={styles.digDeeper} href={detailedHref}>
            <span>{messages.simple.digDeeper}</span>
            <ArrowUpRight className={shell.icon} />
          </Link>
        </div>
      </div>
    </section>
  );
}

type SimpleAnswerViewProps = {
  answer: ReaderGroupedAnswer;
  messages: AskMessages;
  detailedHref: string;
  retryHref?: string;
};

// Default Simple reading mode on /ask: one uncluttered plain-language card
// combining what the matched parliamentary proceedings mean and what the
// documents establish, with compact deduplicated source chips at the bottom
// and a direct "Dig deeper" link into Detailed mode.
export function SimpleAnswerView({
  answer,
  messages,
  detailedHref,
  retryHref,
}: SimpleAnswerViewProps) {
  const abstainHref = askAbstainHref(areAskFollowUpsEnabled());
  const retryAction = retryHref
    ? ({ kind: "link", href: retryHref } as const)
    : undefined;

  if (!answer.simpleSummary) {
    return (
      <section
        id="answer-section"
        className={styles.outcomeWrap}
        aria-labelledby="simple-answer-heading"
      >
        <h2 id="simple-answer-heading" className={shell.srOnly}>
          {messages.simple.heading}
        </h2>
        <AnswerSections
          answer={answer}
          messages={messages}
          baseHeadingLevel={3}
          sectionElement="article"
          abstainHref={abstainHref}
          retry={retryAction}
        />
      </section>
    );
  }

  const summary = answer.simpleSummary;
  const labeledSources = disambiguateLabels(summary.sources);

  return (
    <section
      id="answer-section"
      className={styles.card}
      aria-labelledby="simple-answer-heading"
    >
      <h2 id="simple-answer-heading" className={shell.srOnly}>
        {messages.simple.heading}
      </h2>

      <p className={styles.lead}>{summary.lead}</p>

      {summary.points.length ? (
        <ul className={styles.pointsList}>
          {summary.points.map((point, index) => (
            <li key={`${point.text}-${index}`} className={styles.pointItem}>
              {point.text}
            </li>
          ))}
        </ul>
      ) : null}

      <div className={styles.statusCaveat}>
        <div className={styles.statusBox}>
          <p className={styles.statusLabel}>{messages.simple.statusLabel}</p>
          <p className={styles.statusText}>{summary.statusLine}</p>
        </div>

        {summary.gap ? (
          <div className={styles.gapNote} role="note">
            <div className={styles.gapCopy}>
              <p className={styles.gapLabel}>{messages.answer.gap.label}</p>
              <p className={styles.gapText}>{summary.gap.note}</p>
            </div>
            {summary.gap.canRetry && retryHref ? (
              <Link className={styles.gapRetry} href={retryHref}>
                <span>{messages.retry}</span>
                <ArrowUpRight className={shell.icon} />
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={styles.footer}>
        <div className={styles.sourcesHeader}>
          <p className={styles.sourcesHeading}>
            {messages.simple.sourcesHeading}
          </p>
          <span className={styles.recordCount}>
            {plural(
              answer.language,
              summary.recordCount,
              messages.simple.basedOnRecords,
            )}
          </span>
        </div>

        {labeledSources.length ? (
          <ul className={styles.sourcesList}>
            {labeledSources.map((source) => (
              <li key={source.url} className={styles.sourceItem}>
                <a
                  className={styles.sourceChip}
                  href={source.url}
                  aria-label={`${messages.answer.sourceLabel}: ${source.displayLabel}`}
                >
                  <span className={styles.chipLabel} lang={source.lang}>
                    {source.displayLabel}
                  </span>
                  <ArrowUpRight className={shell.icon} />
                </a>
              </li>
            ))}
          </ul>
        ) : null}

        <div className={styles.ctaRow}>
          <p className={styles.ctaHint}>{messages.simple.digDeeperHint}</p>
          <Link className={styles.digDeeper} href={detailedHref}>
            <span>{messages.simple.digDeeper}</span>
            <ArrowUpRight className={shell.icon} />
          </Link>
        </div>
      </div>
    </section>
  );
}
