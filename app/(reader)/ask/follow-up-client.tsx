"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import {
  messages as catalog,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import {
  buildAccessRedirectPath,
  isRetryableRateLimitReason,
} from "../../../src/reader/access-policy";
import type { SourceLinkContext } from "../../../src/reader/source-context";
import styles from "./ask.module.css";
import { FollowUpForm } from "./follow-up-form";
import { buildSwitchHref, isCalmFollowUpNotice } from "./follow-up-state";
import { FollowUpTurn } from "./follow-up-turn";
import { SwitchPrompt } from "./switch-prompt";
import { UnpinnedFollowUp } from "./unpinned-follow-up";
import { useFollowUp } from "./use-follow-up";

export type FollowUpProps = {
  language: Locale;
  messages: AskMessages;
  // Present when turn 1 resolved to one or more proceedings on /ask.
  pinnedProceedingIds?: string[];
  sourceContext?: SourceLinkContext;
};

function PinnedFollowUpThread({
  language,
  messages,
  pinnedProceedingIds,
  sourceContext,
}: {
  language: Locale;
  messages: AskMessages;
  pinnedProceedingIds: string[];
  sourceContext?: SourceLinkContext;
}) {
  const {
    state,
    switchHeadingRef,
    latestTurnHeadingRef,
    onDraftChange,
    onSubmit,
    onRetry,
    onRetryTurn,
    onDeclineSwitch,
    onDismissReloadNotice,
  } = useFollowUp({ language, pinnedProceedingIds, sourceContext });

  const busy = state.activity.status === "submitting";
  const error = state.activity.status === "idle" ? state.activity.error : null;
  const rateLimitReason =
    state.activity.status === "idle"
      ? state.activity.rateLimitReason
      : undefined;
  const canRetry =
    state.activity.status === "idle" && state.activity.failed !== undefined;
  const calmError = error !== null && isCalmFollowUpNotice(error);
  const showRetryButton =
    canRetry &&
    error !== "unauthorized" &&
    (error === "rate_limited"
      ? isRetryableRateLimitReason(rateLimitReason)
      : !calmError);
  const errorMessage =
    error === "rate_limited"
      ? catalog[language].quota.rateLimits[rateLimitReason ?? "capacity"]
      : error
        ? messages.followUp.errors[error]
        : null;
  const accessHref = (() => {
    if (!sourceContext?.question) return "/access";
    const params = new URLSearchParams({
      q: sourceContext.question,
      l: sourceContext.language,
    });
    if (sourceContext.all) params.set("a", "1");
    for (const id of sourceContext.proceedingApiIds ?? []) {
      params.append("p", id);
    }
    return buildAccessRedirectPath("/ask", `?${params.toString()}`);
  })();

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
              onRetry={onRetryTurn}
              retryDisabled={busy}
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

      {error && errorMessage ? (
        <div
          className={calmError ? styles.followUpStatus : styles.followUpAlert}
          role={calmError ? "status" : "alert"}
        >
          <p>{errorMessage}</p>
          {error === "unauthorized" ? (
            <Link className={styles.followUpRetry} href={accessHref}>
              {messages.followUp.accessLink}
            </Link>
          ) : showRetryButton ? (
            <button
              type="button"
              className={
                calmError ? styles.followUpStatusRetry : styles.followUpRetry
              }
              onClick={onRetry}
            >
              {messages.retry}
            </button>
          ) : null}
        </div>
      ) : null}

      <FollowUpForm
        language={language}
        messages={messages}
        label={messages.followUp.pinnedLabel}
        placeholder={messages.followUp.pinnedPlaceholder}
        busy={busy}
        busyStatus={messages.followUp.checkingStatus}
        onSubmit={handleFormSubmit}
        value={state.draft}
        onValueChange={onDraftChange}
      />
    </section>
  );
}

// On /ask pages with pinned proceedings, holds follow-ups in client memory and
// never switches proceedings without an explicit choice. Without pinned
// proceedings, falls back to the simple GET navigation form.
export function FollowUpClient({
  language,
  messages,
  pinnedProceedingIds,
  sourceContext,
}: FollowUpProps) {
  if (!pinnedProceedingIds?.length) {
    return <UnpinnedFollowUp language={language} messages={messages} />;
  }
  return (
    <PinnedFollowUpThread
      language={language}
      messages={messages}
      pinnedProceedingIds={pinnedProceedingIds}
      sourceContext={sourceContext}
    />
  );
}
