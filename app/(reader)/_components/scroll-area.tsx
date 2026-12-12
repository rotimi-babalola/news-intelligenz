"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "../../_components/icons";
import styles from "./scroll-area.module.css";

type ScrollAreaProps = {
  id?: string;
  label: string;
  moreLabel: string;
  tone?: "card" | "page" | "surface";
  hidden?: boolean;
  className?: string;
  children: ReactNode;
};

// A capped scroll area with an always-visible "More" control at its bottom
// edge. macOS hides overlay scrollbars until the pointer is over the area, so a
// reader who is not hovering it gets no signal that content continues; the
// control is outside the scroll content and remains visible until the end.
export function ScrollArea({
  id,
  label,
  moreLabel,
  tone = "page",
  hidden = false,
  className,
  children,
}: ScrollAreaProps) {
  const area = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Ephemeral DOM measurement: true while scroll content continues below fold.
  const [more, setMore] = useState(false);

  useEffect(() => {
    const node = area.current;
    if (!node || hidden) {
      setMore(false);
      return;
    }
    const update = () => {
      const overflow = node.scrollHeight > node.clientHeight + 1;
      const atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      setMore(overflow && !atEnd);
    };
    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (content.current) observer.observe(content.current);
    return () => {
      node.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [hidden]);

  const revealMore = () => {
    const node = area.current;
    if (!node) return;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    node.scrollBy({
      top: Math.max(180, node.clientHeight * 0.85),
      behavior: reduce ? "auto" : "smooth",
    });
  };

  return (
    <div className={styles.scrollWrap} data-tone={tone} hidden={hidden}>
      <div
        ref={area}
        id={id}
        className={[styles.scrollArea, className].filter(Boolean).join(" ")}
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        <div ref={content}>{children}</div>
      </div>
      {more ? (
        <>
          <span className={styles.scrollFade} aria-hidden="true" />
          <button
            type="button"
            className={styles.moreButton}
            onClick={revealMore}
          >
            {moreLabel}
            <ChevronDown className={styles.icon} />
          </button>
        </>
      ) : null}
    </div>
  );
}
