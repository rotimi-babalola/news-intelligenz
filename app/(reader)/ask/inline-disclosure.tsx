"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "../../_components/icons";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";

type InlineDisclosureProps = {
  id?: string;
  className?: string;
  eyebrow: string;
  title?: string;
  titleId?: string;
  note?: string;
  meta?: string;
  badge?: string;
  // Rendered immediately above the disclosure control; may stream inside its
  // own Suspense boundary without blocking clicks on the expand button.
  summary: ReactNode;
  expandLabel: string;
  collapseLabel: string;
  children: ReactNode;
};

// Reusable condensed-section shell with a single accessible inline disclosure
// control below the summary (default collapsed), expanding full records in place.
export function InlineDisclosure({
  id,
  className,
  eyebrow,
  title,
  titleId,
  note,
  meta,
  badge,
  summary,
  expandLabel,
  collapseLabel,
  children,
}: InlineDisclosureProps) {
  // Ephemeral local disclosure state; defaults collapsed and resets on navigation.
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={[styles.section, className].filter(Boolean).join(" ")}
    >
      <header className={styles.disclosureHeader}>
        <div className={styles.sectionBarTop}>
          <p className={shell.eyebrow}>{eyebrow}</p>
          <div className={styles.sectionBarActions}>
            {note ? <p className={styles.sectionNote}>{note}</p> : null}
            {meta ? <span className={styles.sectionMeta}>{meta}</span> : null}
            {badge ? <span className={styles.badge}>{badge}</span> : null}
          </div>
        </div>
        {title ? (
          <h2 id={titleId} className={styles.answerTitle}>
            {title}
          </h2>
        ) : null}
      </header>

      <div className={styles.disclosureSummary}>{summary}</div>

      <div className={styles.disclosureControlRow}>
        <button
          type="button"
          className={styles.disclosureButton}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span>{open ? collapseLabel : expandLabel}</span>
          <ChevronDown
            className={`${shell.icon} ${styles.disclosureIcon}`}
            data-open={open ? "true" : "false"}
          />
        </button>
      </div>

      <div id={panelId} className={styles.disclosurePanel} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
