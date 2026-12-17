import type { AskMessages } from "../../../src/i18n";
import answerStyles from "./answer-summary.module.css";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import summaryStyles from "./proceedings-summary.module.css";

type AskLoadingSkeletonProps = {
  messages: AskMessages;
};

// Mirrors the condensed 01 proceedings summary and 02 cited answer geometry so
// streaming in the resolved record does not shift the question heading above.
export function AskLoadingSkeleton({ messages }: AskLoadingSkeletonProps) {
  return (
    <div
      className={styles.skeletonWrap}
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-ask-skeleton="true"
    >
      <p className={shell.srOnly}>{messages.loading.status}</p>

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
