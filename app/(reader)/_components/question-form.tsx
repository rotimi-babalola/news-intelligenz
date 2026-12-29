import type { FormEvent, KeyboardEvent, ReactNode, RefObject } from "react";
import type { LandingMessages } from "../../../src/i18n";
import styles from "../reader.module.css";
import { QuestionTransition } from "./question-transition";
import { StatusAlert, type StatusNotice } from "./status-alert";

type QuestionFormProps = {
  messages: LandingMessages;
  question: string;
  busy: boolean;
  verifying: boolean;
  searching: boolean;
  navigating: boolean;
  submitDisabled: boolean;
  notice: StatusNotice | null;
  turnstileSlot?: ReactNode;
  quotaSlot?: ReactNode;
  paused: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQuestionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
};

export function QuestionForm({
  messages,
  question,
  busy,
  verifying,
  searching,
  navigating,
  submitDisabled,
  notice,
  turnstileSlot,
  quotaSlot,
  paused,
  inputRef,
  onQuestionChange,
  onSubmit,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}: QuestionFormProps) {
  const buttonLabel = navigating
    ? messages.openingButton
    : searching
      ? messages.searchingButton
      : verifying
        ? messages.verifyingButton
        : messages.submit;
  const statusCopy = navigating
    ? messages.opening
    : searching
      ? messages.searching
      : verifying
        ? messages.verifying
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
          disabled={submitDisabled}
        >
          {buttonLabel}
        </button>
      </div>

      {turnstileSlot}
      <p className={styles.status} role="status" aria-live="polite">
        {statusCopy}
      </p>
      {notice ? <StatusAlert notice={notice} /> : null}
      {quotaSlot}
    </form>
  );
}
