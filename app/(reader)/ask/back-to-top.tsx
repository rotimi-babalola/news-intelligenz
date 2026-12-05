"use client";

import styles from "./ask.module.css";
import { ArrowUp } from "../../_components/icons";

type BackToTopProps = {
  label: string;
};

// The page is a long read; the button is the explicit way out of the bottom.
export function BackToTop({ label }: BackToTopProps) {
  function backToTop() {
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    // Keep keyboard focus at the top of the page instead of on a button that
    // has just scrolled off screen.
    document.getElementById("question-heading")?.focus({ preventScroll: true });
  }

  return (
    <button type="button" className={styles.backToTop} onClick={backToTop}>
      {label}
      <ArrowUp className={styles.icon} />
    </button>
  );
}
