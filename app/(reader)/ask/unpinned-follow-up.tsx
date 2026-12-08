"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { AskMessages, Locale } from "../../../src/i18n";
import styles from "./ask.module.css";
import { FollowUpForm } from "./follow-up-form";

// Simple GET navigation form used when /ask has no pinned proceedings.
export function UnpinnedFollowUp({
  language,
  messages,
}: {
  language: Locale;
  messages: AskMessages;
}) {
  const router = useRouter();
  // Local submit state, not page state: the route transition unmounts the form.
  const [pending, setPending] = useState(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const question = String(data.get("q") ?? "").trim();
    if (!question) return;
    setPending(true);
    const params = new URLSearchParams({ q: question, l: language });
    const current = new URLSearchParams(window.location.search);
    if (current.get("q") === question && current.get("l") === language) {
      window.location.reload();
      return;
    }
    router.push(`/ask?${params.toString()}`);
  }

  return (
    <section
      id="follow-up"
      className={styles.followUp}
      aria-labelledby="follow-up-heading"
    >
      <h2 id="follow-up-heading" className={styles.followUpTitle}>
        {messages.followUp.heading}
      </h2>
      <FollowUpForm
        language={language}
        messages={messages}
        label={messages.followUp.label}
        placeholder={messages.followUp.placeholder}
        busy={pending}
        busyStatus={messages.followUp.askingStatus}
        onSubmit={onSubmit}
        required
      />
    </section>
  );
}
