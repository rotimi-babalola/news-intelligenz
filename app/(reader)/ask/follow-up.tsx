"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import type { AskMessages, Locale } from "../../../src/i18n";
import styles from "./ask.module.css";
import { BackToTop } from "./back-to-top";

type FollowUpProps = {
  language: Locale;
  messages: AskMessages;
};

// A GET form, enhanced for the browser: the no-JS path still lands on
// /ask?q=…; with JS the route transition exposes a pending button and status
// while the next search and answer render.
export function FollowUp({ language, messages }: FollowUpProps) {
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
    // A same-question submit would not navigate; refresh the server route.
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
      <form
        className={styles.form}
        action="/ask"
        method="get"
        onSubmit={onSubmit}
        aria-busy={pending}
      >
        <label className={styles.formLabel} htmlFor="follow-up-question">
          {messages.followUp.label}
        </label>
        <div className={styles.formRow}>
          <input
            id="follow-up-question"
            className={styles.input}
            type="text"
            name="q"
            placeholder={messages.followUp.placeholder}
            maxLength={MAX_BRIEF_QUESTION_LENGTH}
            autoComplete="off"
            required
            disabled={pending}
          />
          <input type="hidden" name="l" value={language} />
          <button className={styles.askButton} type="submit" disabled={pending}>
            {pending ? (
              <>
                <span className={styles.spinner} aria-hidden="true" />
                {messages.followUp.asking}
              </>
            ) : (
              messages.followUp.submit
            )}
          </button>
        </div>
      </form>
      <p className={styles.help} role="status" aria-live="polite">
        {pending ? messages.followUp.askingStatus : messages.followUp.help}
      </p>
      <div className={styles.backToTopRow}>
        <BackToTop label={messages.backToTop} />
      </div>
    </section>
  );
}
