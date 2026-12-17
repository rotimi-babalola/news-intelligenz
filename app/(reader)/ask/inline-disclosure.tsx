import type { ReactNode } from "react";
import { ChevronDown } from "../../_components/icons";
import shell from "./ask.module.css";
import reading from "./ask-reading.module.css";
import styles from "./proceedings-summary.module.css";

type AskSectionHeaderProps = {
  eyebrow: string;
  title?: string;
  titleId?: string;
  note?: string;
  meta?: string;
  badge?: string;
};

function AskSectionHeader({
  eyebrow,
  title,
  titleId,
  note,
  meta,
  badge,
}: AskSectionHeaderProps) {
  return (
    <header className={styles.disclosureHeader}>
      <div className={reading.sectionBarTop}>
        <p className={shell.eyebrow}>{eyebrow}</p>
        <div className={reading.sectionBarActions}>
          {note ? <p className={reading.sectionNote}>{note}</p> : null}
          {meta ? <span className={reading.sectionMeta}>{meta}</span> : null}
          {badge ? <span className={reading.badge}>{badge}</span> : null}
        </div>
      </div>
      {title ? (
        <h2 id={titleId} className={reading.answerTitle}>
          {title}
        </h2>
      ) : null}
    </header>
  );
}

type AskSectionProps = AskSectionHeaderProps & {
  id?: string;
  className?: string;
  children: ReactNode;
};

// Static reading section without a collapse control, used for pending, failed,
// and direct-outcome states where there is nothing to collapse.
export function AskSection({
  id,
  className,
  eyebrow,
  title,
  titleId,
  note,
  meta,
  badge,
  children,
}: AskSectionProps) {
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={[reading.section, className].filter(Boolean).join(" ")}
    >
      <AskSectionHeader
        eyebrow={eyebrow}
        title={title}
        titleId={titleId}
        note={note}
        meta={meta}
        badge={badge}
      />
      <div className={reading.sectionBodyPlain}>{children}</div>
    </section>
  );
}

type InlineDisclosureProps = AskSectionHeaderProps & {
  id?: string;
  className?: string;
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
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      className={[reading.section, className].filter(Boolean).join(" ")}
    >
      <AskSectionHeader
        eyebrow={eyebrow}
        title={title}
        titleId={titleId}
        note={note}
        meta={meta}
        badge={badge}
      />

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
