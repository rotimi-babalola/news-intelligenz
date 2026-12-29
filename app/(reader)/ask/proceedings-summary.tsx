import Link from "next/link";
import type { ReactNode } from "react";
import { sharedDatabase } from "../../../src/db";
import type { Dossier } from "../../../src/dip/explain/types";
import {
  formatDate,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import { summarizeProceedings } from "../../../src/reader/ask";
import {
  fallbackProceedingsSummary,
  type ProceedingsSummary,
} from "../../../src/reader/proceedings-summary";
import {
  decorateProceedingsSummary,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import {
  ReaderSpendRefusedError,
  type ReaderSpendGuard,
} from "../../../src/reader/spend-guard";
import { ArrowUpRight } from "../../_components/icons";
import shell from "./ask.module.css";
import reading from "./ask-reading.module.css";
import { ExpandableTopic } from "./expandable-topic";
import styles from "./proceedings-summary.module.css";
import { QuotaSync } from "./quota-sync";

type ProceedingsSummaryStreamProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  messages: AskMessages;
  sourceContext?: SourceLinkContext;
  beforeSpend?: ReaderSpendGuard;
  shouldSyncQuota?: () => boolean;
};

// Streams Section 01's fast-model summary inside its own Suspense boundary,
// completely independent of Section 02 explainer brief generation.
export async function ProceedingsSummaryStream({
  question,
  language,
  dossiers,
  messages,
  sourceContext,
  beforeSpend,
  shouldSyncQuota,
}: ProceedingsSummaryStreamProps): Promise<ReactNode> {
  let summary: ProceedingsSummary;
  try {
    const prisma = sharedDatabase();
    summary = await summarizeProceedings(prisma, {
      question,
      language,
      dossiers,
      beforeSpend,
    });
  } catch (cause) {
    if (
      cause instanceof ReaderSpendRefusedError &&
      cause.decision.status === "unauthorized"
    ) {
      return null;
    }
    if (!(cause instanceof ReaderSpendRefusedError)) {
      console.error("Proceedings summary stream failed", cause);
    }
    summary = fallbackProceedingsSummary(dossiers, language);
  }

  return (
    <>
      <QuotaSync shouldSync={shouldSyncQuota} />
      <ProceedingsSummaryView
        summary={decorateProceedingsSummary(summary, sourceContext)}
        language={language}
        messages={messages}
      />
    </>
  );
}

type ProceedingsSummaryViewProps = {
  summary: ProceedingsSummary;
  language: Locale;
  messages: AskMessages;
};

export function ProceedingsSummaryView({
  summary,
  language,
  messages,
}: ProceedingsSummaryViewProps) {
  return (
    <div className={styles.summaryBody}>
      <p className={styles.summaryLead}>{summary.lead}</p>
      <ul className={styles.summaryList}>
        {summary.items.map((item) => {
          const stageText = item.stage ?? messages.record.stageUnknown;
          const dateText = item.lastActivity
            ? formatDate(item.lastActivity, language)
            : null;
          return (
            <li key={item.proceedingApiId} className={styles.summaryItem}>
              <div className={styles.summaryItemContent}>
                <ExpandableTopic
                  topic={item.topic}
                  fullTopic={item.fullTopic}
                  lang={item.topicLang}
                  showFullLabel={messages.record.showFullTitle}
                  hideFullLabel={messages.record.hideFullTitle}
                />
                <p className={styles.summaryMeta}>
                  {item.type ? (
                    <>
                      <span lang={item.typeLang}>{item.type}</span>
                      <span
                        className={styles.summaryMetaSep}
                        aria-hidden="true"
                      >
                        ·
                      </span>
                    </>
                  ) : null}
                  <span lang={item.stageLang}>{stageText}</span>
                  {dateText ? (
                    <>
                      <span
                        className={styles.summaryMetaSep}
                        aria-hidden="true"
                      >
                        ·
                      </span>
                      <span className={styles.summaryDate}>{dateText}</span>
                    </>
                  ) : null}
                </p>
                <p className={styles.summaryRelevance}>{item.relevance}</p>
              </div>
              <Link className={styles.summarySourceLink} href={item.sourceUrl}>
                <span>{messages.record.sourceLink}</span>
                <ArrowUpRight className={shell.icon} />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type ProceedingsSummaryPendingProps = {
  count: number;
  language: Locale;
  messages: AskMessages;
};

// Reserves the condensed summary geometry while the fast-model summary streams
// so the inline disclosure control below stays stationary and immediately clickable.
export function ProceedingsSummaryPending({
  count,
  language,
  messages,
}: ProceedingsSummaryPendingProps) {
  const rows = Math.max(1, Math.min(count, 3));
  return (
    <div
      className={styles.summaryPending}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <p className={styles.summaryPendingLabel}>
        {plural(language, count, messages.record.summaryPending)}
      </p>
      <div className={styles.summarySkeletonList} aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className={styles.summarySkeletonRow}>
            <div className={styles.summarySkeletonBody}>
              <div
                className={`${reading.skeletonLine} ${styles.summarySkeletonTopic}`}
              />
              <div
                className={`${reading.skeletonLine} ${styles.summarySkeletonMeta}`}
              />
              <div
                className={`${reading.skeletonLine} ${styles.summarySkeletonRelevance}`}
              />
            </div>
            <div
              className={`${reading.skeletonLine} ${styles.summarySkeletonLink}`}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
