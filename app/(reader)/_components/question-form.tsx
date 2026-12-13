import type { FormEvent, KeyboardEvent, RefObject } from "react";
import type { LandingMessages } from "../../../src/i18n";
import styles from "../reader.module.css";
import { QuestionTransition } from "./question-transition";
import { StatusAlert, type AlertAction } from "./status-alert";

type QuestionFormProps = {
  messages: LandingMessages;
  question: string;
  busy: boolean;
  searching: boolean;
  navigating: boolean;
  error: string | null;
  errorAction?: AlertAction;
  errorRole: "alert" | "status";
  errorShowRetry: boolean;
  paused: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQuestionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onRetry: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
};

export function QuestionForm({
  messages,
  question,
  busy,
  searching,
  navigating,
  error,
  errorAction,
  errorRole,
  errorShowRetry,
  paused,
  inputRef,
  onQuestionChange,
  onSubmit,
  onRetry,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}: QuestionFormProps) {
  const buttonLabel = navigating
    ? messages.openingButton
    : searching
      ? messages.searchingButton
      : messages.submit;
  const statusCopy = navigating
    ? messages.opening
    : searching
      ? messages.searching
      : "";

  return (
    <form
      className={styles.form}
      noValidate
      aria-busy={busy}
      onSubmit={onSubmit}
    >
      <label className={styles.label} htmlFor="question">
        {messages.label}
      </label>
      <div className={styles.askRow}>
        <QuestionTransition>
          <input
            ref={inputRef}
            className={styles.input}
            id="question"
            name="question"
            type="text"
            maxLength={1000}
            autoComplete="off"
            spellCheck={false}
            value={question}
            placeholder={messages.placeholder}
            disabled={paused}
            onChange={(event) => onQuestionChange(event.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={onCompositionStart}
            onCompositionEnd={onCompositionEnd}
          />
        </QuestionTransition>
        <button
          className={styles.submit}
          type="submit"
          disabled={busy || paused}
        >
          {buttonLabel}
        </button>
      </div>

      <p className={styles.status} role="status" aria-live="polite">
        {statusCopy}
      </p>
      {paused ? (
        <StatusAlert
          message={messages.errors.service_paused}
          retryLabel={messages.retry}
          onRetry={onRetry}
          disabled
          showRetry={false}
          role="status"
        />
      ) : error ? (
        <StatusAlert
          message={error}
          retryLabel={messages.retry}
          onRetry={onRetry}
          disabled={busy}
          action={errorAction}
          showRetry={errorShowRetry}
          role={errorRole}
        />
      ) : null}
    </form>
  );
}
