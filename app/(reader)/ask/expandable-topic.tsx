"use client";

import { useId, useState } from "react";
import styles from "./proceedings-summary.module.css";

type ExpandableTopicProps = {
  topic: string;
  fullTopic?: string;
  lang?: "de";
  showFullLabel: string;
  hideFullLabel: string;
};

// Renders a proceeding topic cleanly; when a verbose official title was
// shortened for the condensed list, offers an accessible inline toggle to
// inspect the full verbatim title without relying on hover tooltips.
export function ExpandableTopic({
  topic,
  fullTopic,
  lang,
  showFullLabel,
  hideFullLabel,
}: ExpandableTopicProps) {
  // Ephemeral local expand/collapse state for long shortened official titles.
  const [expanded, setExpanded] = useState(false);
  const topicId = useId();

  if (!fullTopic) {
    return (
      <p className={styles.summaryTopic} lang={lang}>
        {topic}
      </p>
    );
  }

  return (
    <div className={styles.topicWrap}>
      <p
        id={topicId}
        className={
          expanded
            ? styles.summaryTopic
            : `${styles.summaryTopic} ${styles.summaryTopicClamped}`
        }
        lang={lang}
      >
        {expanded ? fullTopic : topic}
      </p>
      <button
        type="button"
        className={styles.topicToggle}
        aria-expanded={expanded}
        aria-controls={topicId}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? hideFullLabel : showFullLabel}
      </button>
    </div>
  );
}
