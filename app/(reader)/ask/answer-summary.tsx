import Link from "next/link";
import type { AskMessages, Locale } from "../../../src/i18n";
import { plural } from "../../../src/i18n";
import type { ReaderCitation } from "../../../src/reader/answer";
import type {
  ReaderAnswerSummary,
  ReaderCitedSource,
} from "../../../src/reader/answer-summary";
import { ArrowUpRight } from "../../_components/icons";
import shell from "./ask.module.css";
import styles from "./answer-summary.module.css";

function CitationChips({
  citations,
  sourceLabel,
}: {
  citations: readonly ReaderCitation[];
  sourceLabel: string;
}) {
  if (!citations.length) return null;
  return (
    <div className={styles.statementCitations}>
      {citations.map((citation) => (
        <a
          key={citation.url}
          className={styles.citationChip}
          href={citation.url}
          aria-label={`${sourceLabel}: ${citation.label}`}
        >
          <span className={styles.chipLabel} lang={citation.lang}>
            {citation.label}
          </span>
          <ArrowUpRight className={shell.icon} />
        </a>
      ))}
    </div>
  );
}

type AnswerSummaryViewProps = {
  summary: ReaderAnswerSummary;
  messages: AskMessages;
  retryHref?: string;
};

// Condensed Section 02 answer surface rendered above the inline breakdown
// disclosure: short cited lead, concise cited bullets, and an upfront gap note
// whenever the grouped answer is partial or mixed.
export function AnswerSummaryView({
  summary,
  messages,
  retryHref,
}: AnswerSummaryViewProps) {
  return (
    <div className={styles.summaryBody}>
      <div className={styles.leadBlock}>
        <p className={styles.summaryLead}>{summary.lead}</p>
        {summary.leadCitations?.length ? (
          <CitationChips
            citations={summary.leadCitations}
            sourceLabel={messages.answer.sourceLabel}
          />
        ) : null}
      </div>

      {summary.points.length ? (
        <ul className={styles.pointsList}>
          {summary.points.map((point, index) => (
            <li key={`${point.text}-${index}`} className={styles.pointItem}>
              <p className={styles.pointText}>{point.text}</p>
              <CitationChips
                citations={point.citations}
                sourceLabel={messages.answer.sourceLabel}
              />
            </li>
          ))}
        </ul>
      ) : null}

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
  );
}

type CitedSourcesStripProps = {
  sources: readonly ReaderCitedSource[];
  language: Locale;
  messages: AskMessages;
};

// Compact deduplicated strip of cited parliamentary documents/pages and steps
// rendered at the top of the expanded Section 02 panel above the claim cards.
export function CitedSourcesStrip({
  sources,
  language,
  messages,
}: CitedSourcesStripProps) {
  if (!sources.length) return null;
  return (
    <div className={styles.sourcesStrip}>
      <div className={styles.sourcesHeader}>
        <p className={styles.sourcesHeading}>
          {messages.answer.citedSourcesHeading}
        </p>
        <span className={styles.sourcesCount}>
          {plural(language, sources.length, messages.answer.citedSourcesCount)}
        </span>
      </div>
      <ul className={styles.sourcesList}>
        {sources.map((source) => (
          <li key={source.url} className={styles.sourceListItem}>
            <a
              className={styles.sourceChip}
              href={source.url}
              aria-label={`${messages.answer.sourceLabel}: ${source.label}`}
            >
              <span className={styles.chipLabel} lang={source.lang}>
                {source.label}
              </span>
              <ArrowUpRight className={shell.icon} />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
