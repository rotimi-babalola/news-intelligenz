"use client";

import { useState } from "react";
import type { AskMessages } from "../../../src/i18n";
import styles from "./ask.module.css";
import { ArrowUpRight } from "../../_components/icons";

type CopyLinkProps = {
  href: string;
  messages: AskMessages["copy"];
};

// The copied link reproduces the question and its pinned proceedings; the
// answer itself is generated again, so the label says "question link".
export function CopyLink({ href, messages }: CopyLinkProps) {
  // Ephemeral confirmation only; no page state depends on it.
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        new URL(href, window.location.origin).toString(),
      );
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <span className={styles.copy}>
      <button type="button" className={styles.copyButton} onClick={copy}>
        {messages.label}
        <ArrowUpRight className={styles.icon} />
      </button>
      <span className={styles.copyStatus} role="status" aria-live="polite">
        {status === "copied"
          ? messages.copied
          : status === "failed"
            ? messages.failed
            : ""}
      </span>
    </span>
  );
}
