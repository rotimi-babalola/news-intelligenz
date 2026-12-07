"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import { plural, type AskMessages, type Locale } from "../../../src/i18n";
import styles from "./ask.module.css";
import { BackToTop } from "./back-to-top";
import { buildSwitchHref } from "./follow-up-state";
import { FollowUpTurn } from "./follow-up-turn";
import { SwitchPrompt } from "./switch-prompt";
import { useFollowUp } from "./use-follow-up";

type FollowUpProps = {
  language: Locale;
  messages: AskMessages;
  // Present when turn 1 resolved to one or more proceedings on /ask.
  pinnedProceedingIds?: string[];
};

function UnpinnedFollowUp({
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

function PinnedFollowUpThread({
  language,
  messages,
  pinnedProceedingIds,
}: {
  language: Locale;
  messages: AskMessages;
  pinnedProceedingIds: string[];
}) {
  const {
    state,
    switchHeadingRef,
    latestTurnHeadingRef,
    onDraftChange,
    onSubmit,
    onRetry,
    onDeclineSwitch,
    onDismissReloadNotice,
  } = useFollowUp({ language, pinnedProceedingIds });

  const busy = state.activity.status === "submitting";
  const error = state.activity.status === "idle" ? state.activity.error : null;
  const failedQuestion =
    state.activity.status === "idle" ? state.activity.failedQuestion : null;

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <section
      id="follow-up"
      className={styles.followUp}
      aria-labelledby="follow-up-heading"
    >
      <p className={styles.eyebrow}>{messages.followUp.pinnedEyebrow}</p>
      <h2 id="follow-up-heading" className={styles.followUpTitle}>
        {messages.followUp.pinnedHeading}
      </h2>
      <p className={styles.followUpScope}>
        {plural(
          language,
          pinnedProceedingIds.length,
          messages.followUp.pinnedScope,
        )}
      </p>

      {state.clearedOnReload ? (
        <div className={styles.reloadNotice} role="status" aria-live="polite">
          <p>{messages.followUp.reloadCleared}</p>
          <button
            type="button"
            className={styles.reloadDismiss}
            onClick={onDismissReloadNotice}
          >
            {messages.followUp.dismiss}
          </button>
        </div>
      ) : null}

      {state.turns.length ? (
        <div className={styles.followUpThread}>
          {state.turns.map((turn, index) => (
            <FollowUpTurn
              key={turn.id}
              turn={turn}
              index={index}
              pinnedCount={pinnedProceedingIds.length}
              language={language}
              messages={messages}
              headingRef={
                index === state.turns.length - 1
                  ? latestTurnHeadingRef
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}

      {state.activity.status === "switch_prompted" ? (
        <SwitchPrompt
          candidate={state.activity.candidate}
          switchHref={buildSwitchHref({
            question: state.activity.question,
            candidateApiId: state.activity.candidate.apiId,
            language,
          })}
          pinnedCount={pinnedProceedingIds.length}
          language={language}
          messages={messages}
          headingRef={switchHeadingRef}
          onDecline={onDeclineSwitch}
        />
      ) : null}

      {error ? (
        <div className={styles.followUpAlert} role="alert">
          <p>{messages.followUp.errors[error]}</p>
          {failedQuestion ? (
            <button
              type="button"
              className={styles.followUpRetry}
              onClick={onRetry}
            >
              {messages.retry}
            </button>
          ) : null}
        </div>
      ) : null}

      <form
        className={styles.form}
        action="/ask"
        method="get"
        onSubmit={handleFormSubmit}
        aria-busy={busy}
      >
        <label className={styles.formLabel} htmlFor="follow-up-question">
          {messages.followUp.pinnedLabel}
        </label>
        <div className={styles.formRow}>
          <input
            id="follow-up-question"
            className={styles.input}
            type="text"
            name="q"
            value={state.draft}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={messages.followUp.pinnedPlaceholder}
            maxLength={MAX_BRIEF_QUESTION_LENGTH}
            autoComplete="off"
            disabled={busy}
          />
          <input type="hidden" name="l" value={language} />
          {pinnedProceedingIds.map((apiId) => (
            <input key={apiId} type="hidden" name="p" value={apiId} />
          ))}
          <button className={styles.askButton} type="submit" disabled={busy}>
            {busy ? (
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
        {busy ? messages.followUp.checkingStatus : messages.followUp.help}
      </p>
      <div className={styles.backToTopRow}>
        <BackToTop label={messages.backToTop} />
      </div>
    </section>
  );
}

// On /ask pages with pinned proceedings, holds follow-ups in client memory and
// never switches proceedings without an explicit choice. Without pinned
// proceedings, falls back to the simple GET navigation form.
export function FollowUp({
  language,
  messages,
  pinnedProceedingIds,
}: FollowUpProps) {
  if (!pinnedProceedingIds?.length) {
    return <UnpinnedFollowUp language={language} messages={messages} />;
  }
  return (
    <PinnedFollowUpThread
      language={language}
      messages={messages}
      pinnedProceedingIds={pinnedProceedingIds}
    />
  );
}
