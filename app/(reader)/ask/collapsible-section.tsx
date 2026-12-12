"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { ChevronDown, ChevronUp } from "../../_components/icons";
import { ScrollArea } from "../_components/scroll-area";

type CollapsibleSectionProps = {
  id?: string;
  eyebrow: string;
  title?: string;
  titleId?: string;
  note?: string;
  meta?: string;
  badge?: string;
  scrollLabel: string;
  moreLabel?: string;
  collapseLabel: string;
  expandLabel: string;
  // False when the child owns its own scroll area (the proceeding card caps
  // its timeline) or when the body is too short to need one.
  bodyScroll?: boolean;
  className?: string;
  children: ReactNode;
};

// A capped reading section with the collapse control in its sticky header. The
// body scrolls inside the cap, so a 14-step timeline or a long cited answer
// cannot push the rest of the page out of reach; collapsing shortens the page
// without moving the control away from the reader.
export function CollapsibleSection({
  id,
  eyebrow,
  title,
  titleId,
  note,
  meta,
  badge,
  scrollLabel,
  moreLabel,
  collapseLabel,
  expandLabel,
  bodyScroll = true,
  className,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);

  useEffect(() => {
    if (wasOpen.current && !open) {
      const reduce = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      sectionRef.current?.scrollIntoView({
        block: "start",
        behavior: reduce ? "auto" : "smooth",
      });
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <section
      ref={sectionRef}
      id={id}
      tabIndex={id ? -1 : undefined}
      className={[styles.section, className].filter(Boolean).join(" ")}
    >
      <header className={styles.sectionBar}>
        <div className={styles.sectionBarTop}>
          <p className={shell.eyebrow}>{eyebrow}</p>
          <div className={styles.sectionBarActions}>
            {note ? <p className={styles.sectionNote}>{note}</p> : null}
            {meta ? <span className={styles.sectionMeta}>{meta}</span> : null}
            {badge ? <span className={styles.badge}>{badge}</span> : null}
            <button
              type="button"
              className={styles.toggle}
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? collapseLabel : expandLabel}
              {open ? (
                <ChevronUp className={shell.icon} />
              ) : (
                <ChevronDown className={shell.icon} />
              )}
            </button>
          </div>
        </div>
        {title ? (
          <h2 id={titleId} className={styles.answerTitle}>
            {title}
          </h2>
        ) : null}
      </header>

      {bodyScroll ? (
        <ScrollArea
          id={bodyId}
          label={scrollLabel}
          moreLabel={moreLabel ?? scrollLabel}
          tone="page"
          hidden={!open}
          className={styles.sectionBody}
        >
          {children}
        </ScrollArea>
      ) : (
        <div id={bodyId} className={styles.sectionBodyPlain} hidden={!open}>
          {children}
        </div>
      )}
    </section>
  );
}
