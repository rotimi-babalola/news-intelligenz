import type { AskMessages } from "../../../src/i18n";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";

type AskLoadingSkeletonProps = {
  messages: AskMessages;
};

// Mirrors the 01 proceeding card and 02 cited answer geometry so streaming in
// the resolved record does not shift the question heading above.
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
        <div className={styles.sectionBar}>
          <div className={styles.sectionBarTop}>
            <p className={shell.eyebrow}>{messages.record.section}</p>
          </div>
        </div>
        <div className={styles.sectionBodyPlain}>
          <div className={styles.dossier}>
            <div className={`${styles.skeletonLine} ${styles.skeletonTitle}`} />
            <div
              className={`${styles.skeletonLine} ${styles.skeletonTitleShort}`}
            />
            <div className={styles.facts}>
              {[0, 1, 2].map((index) => (
                <div key={index} className={styles.fact}>
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonLabel}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonValue}`}
                  />
                </div>
              ))}
            </div>
            <div className={styles.skeletonTimeline}>
              {[0, 1].map((index) => (
                <div key={index} className={styles.step}>
                  <span className={styles.skeletonCircle} />
                  <div className={styles.stepBody}>
                    <div
                      className={`${styles.skeletonLine} ${styles.skeletonDate}`}
                    />
                    <div
                      className={`${styles.skeletonLine} ${styles.skeletonStepTitle}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section
        id="answer-section"
        className={`${styles.section} ${styles.answerSection}`}
        aria-hidden="true"
      >
        <div className={styles.sectionBar}>
          <div className={styles.sectionBarTop}>
            <p className={shell.eyebrow}>{messages.answer.section}</p>
          </div>
        </div>
        <div className={styles.sectionBodyPlain}>
          <div
            className={`${styles.skeletonLine} ${styles.skeletonAnswerHeading}`}
          />
          <div className={styles.skeletonClaims}>
            {[0, 1, 2].map((index) => (
              <div key={index} className={styles.claim}>
                <div className={styles.skeletonClaimLines}>
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonClaimFull}`}
                  />
                  <div
                    className={`${styles.skeletonLine} ${styles.skeletonClaimShort}`}
                  />
                </div>
                <div
                  className={`${styles.skeletonLine} ${styles.skeletonCite}`}
                />
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
