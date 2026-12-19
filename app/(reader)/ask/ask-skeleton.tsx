import type { AskMessages } from "../../../src/i18n";
import type { AskReadingMode } from "../../../src/reader/source-context";
import answerStyles from "./answer-summary.module.css";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import summaryStyles from "./proceedings-summary.module.css";
import simpleStyles from "./simple-answer.module.css";

type AskLoadingSkeletonProps = {
  messages: AskMessages;
  mode?: AskReadingMode;
};

// Mirrors the active /ask reading mode geometry (Simple unified card by
// default, or condensed 01/02 layout when m=detailed) so streaming in the
// resolved record does not shift the question heading above.
export function AskLoadingSkeleton({
  messages,
  mode = "simple",
}: AskLoadingSkeletonProps) {
  if (mode === "simple") {
    return (
      <div
        className={styles.skeletonWrap}
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-ask-skeleton="true"
        data-ask-skeleton-mode="simple"
      >
        <p className={shell.srOnly}>{messages.loading.status}</p>

        <div className={simpleStyles.modeBar} aria-hidden="true">
          <div
            className={`${styles.skeletonLine} ${simpleStyles.skeletonModePill}`}
          />
        </div>

        <section
          id="answer-section"
          className={simpleStyles.card}
          aria-hidden="true"
        >
          <div className={simpleStyles.skeletonLeadGroup}>
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonLeadLine}`}
            />
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonLeadShort}`}
            />
          </div>

          <div className={simpleStyles.skeletonPoints}>
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonPointFull}`}
            />
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonPointMid}`}
            />
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonPointShort}`}
            />
          </div>

          <div className={simpleStyles.skeletonStatusBox}>
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonStatusLabel}`}
            />
            <div
              className={`${styles.skeletonLine} ${simpleStyles.skeletonStatusLine}`}
            />
          </div>

          <div className={simpleStyles.footer}>
            <div className={simpleStyles.sourcesHeader}>
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonStatusLabel}`}
              />
            </div>
            <div className={simpleStyles.skeletonFooterChips}>
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonChip}`}
              />
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonChipShort}`}
              />
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonChip}`}
              />
            </div>
            <div className={simpleStyles.ctaRow}>
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonCtaHint}`}
              />
              <div
                className={`${styles.skeletonLine} ${simpleStyles.skeletonCtaButton}`}
              />
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div
      className={styles.skeletonWrap}
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-ask-skeleton="true"
      data-ask-skeleton-mode="detailed"
    >
      <p className={shell.srOnly}>{messages.loading.status}</p>

      <div className={simpleStyles.modeBar} aria-hidden="true">
        <div
          className={`${styles.skeletonLine} ${simpleStyles.skeletonModePill}`}
        />
      </div>

      <section className={styles.section} aria-hidden="true">
        <div className={summaryStyles.disclosureHeader}>
          <div className={styles.sectionBarTop}>
            <p className={shell.eyebrow}>{messages.record.section}</p>
          </div>
        </div>
        <div className={summaryStyles.disclosureSummary}>
          <div
            className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonLead}`}
          />
          <div className={summaryStyles.summarySkeletonList}>
            {[0, 1].map((index) => (
              <div key={index} className={summaryStyles.summarySkeletonRow}>
                <div className={summaryStyles.summarySkeletonBody}>
                  <div
                    className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonTopic}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonMeta}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonRelevance}`}
                  />
                </div>
                <div
                  className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonLink}`}
                />
              </div>
            ))}
          </div>
          <div
            className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonButton}`}
          />
        </div>
      </section>

      <section
        id="answer-section"
        className={`${styles.section} ${styles.answerSection}`}
        aria-hidden="true"
      >
        <div className={summaryStyles.disclosureHeader}>
          <div className={styles.sectionBarTop}>
            <p className={shell.eyebrow}>{messages.answer.section}</p>
          </div>
          <div
            className={`${styles.skeletonLine} ${styles.skeletonAnswerHeading}`}
          />
        </div>
        <div className={summaryStyles.disclosureSummary}>
          <div
            className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonLead}`}
          />
          <div className={answerStyles.skeletonChipRow}>
            <div
              className={`${styles.skeletonLine} ${answerStyles.skeletonChip}`}
            />
          </div>
          <div className={answerStyles.pointsList}>
            {[0, 1].map((index) => (
              <div key={index} className={answerStyles.pointItem}>
                <div className={styles.skeletonClaimLines}>
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonClaimFull}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonClaimShort}`}
                  />
                </div>
                <div className={answerStyles.skeletonChipRow}>
                  <div
                    className={`${styles.skeletonLine} ${answerStyles.skeletonChip}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${answerStyles.skeletonChipShort}`}
                  />
                </div>
              </div>
            ))}
          </div>
          <div
            className={`${styles.skeletonLine} ${summaryStyles.summarySkeletonButton}`}
          />
        </div>
      </section>
    </div>
  );
}
