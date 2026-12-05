"use client";

import { useEffect, useRef } from "react";
import type { DisclaimerMessages, Locale } from "../../../src/i18n";
import { Close } from "../../_components/icons";
import styles from "../reader.module.css";

const STORAGE_KEY = "klarantwort.ai-disclaimer-dismissed";

type AiDisclaimerProps = {
  language: Locale;
  messages: DisclaimerMessages;
};

// Home-only first-visit notice. Once closed it stays closed in this browser.
export function AiDisclaimer({ language, messages }: AiDisclaimerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY)) return;
    } catch {
      // Blocked storage only costs the reader the notice again next visit.
    }
    dialogRef.current?.showModal();
  }, []);

  function dismiss() {
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Same as above: dismissal still works for this page view.
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.disclaimer}
      lang={language}
      aria-labelledby="ai-disclaimer-title"
      onClose={dismiss}
    >
      <div className={styles.disclaimerTop}>
        <p className={styles.disclaimerBrand}>Klarantwort</p>
        <form method="dialog">
          <button
            className={styles.disclaimerClose}
            type="submit"
            aria-label={messages.close}
          >
            <Close />
          </button>
        </form>
      </div>
      <h2 id="ai-disclaimer-title" className={styles.disclaimerTitle}>
        {messages.title}
      </h2>
      <p className={styles.disclaimerBody}>{messages.body}</p>
      <form method="dialog" className={styles.disclaimerActions}>
        <button className={styles.submit} type="submit">
          {messages.dismiss}
        </button>
      </form>
    </dialog>
  );
}
