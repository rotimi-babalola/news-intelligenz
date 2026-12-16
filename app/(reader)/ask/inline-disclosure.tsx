import type { ReactNode } from "react";
import { ChevronDown } from "../../_components/icons";
import shell from "./ask.module.css";
import reading from "./ask-reading.module.css";
import styles from "./proceedings-summary.module.css";

type InlineDisclosureProps = {
  id?: string;
  eyebrow: string;
  note?: string;
  meta?: string;
  // Rendered immediately above the disclosure control; may stream inside its
  // own Suspense boundary without blocking clicks on the expand control.
  summary: ReactNode;
  expandLabel: string;
  collapseLabel: string;
  children: ReactNode;
};

// Native HTML <details>/<summary> disclosure shell (default collapsed). Works
// with zero client JavaScript so full records remain accessible before
// hydration and when JavaScript is disabled.
export function InlineDisclosure({
  id,
  eyebrow,
  note,
  meta,
  summary,
  expandLabel,
  collapseLabel,
  children,
}: InlineDisclosureProps) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className={reading.section}>
      <header className={styles.disclosureHeader}>
        <div className={reading.sectionBarTop}>
          <p className={shell.eyebrow}>{eyebrow}</p>
          <div className={reading.sectionBarActions}>
            {note ? <p className={reading.sectionNote}>{note}</p> : null}
            {meta ? <span className={reading.sectionMeta}>{meta}</span> : null}
          </div>
        </div>
      </header>

      <div className={styles.disclosureSummary}>{summary}</div>

      <details className={styles.disclosureDetails}>
        <summary className={styles.disclosureButton}>
          <span className={styles.disclosureLabelExpand}>{expandLabel}</span>
          <span className={styles.disclosureLabelCollapse}>
            {collapseLabel}
          </span>
          <ChevronDown className={`${shell.icon} ${styles.disclosureIcon}`} />
        </summary>
        <div className={styles.disclosurePanel}>{children}</div>
      </details>
    </section>
  );
}
