import type { FormEvent, KeyboardEvent, RefObject } from "react";
import type { LandingMessages } from "../../../src/i18n";
import styles from "../reader.module.css";
import { StatusAlert } from "./status-alert";

type QuestionFormProps = {
  messages: LandingMessages;
  question: string;
  searching: boolean;
  error: string | null;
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
  searching,
  error,
  inputRef,
  onQuestionChange,
  onSubmit,
  onRetry,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}: QuestionFormProps) {
  return (
    <form
      className={styles.form}
      noValidate
      aria-busy={searching}
      onSubmit={onSubmit}
    >
      <label className={styles.label} htmlFor="question">
        {messages.label}
      </label>
      <div className={styles.askRow}>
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
          onChange={(event) => onQuestionChange(event.target.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
        />
        <button className={styles.submit} type="submit" disabled={searching}>
          {searching ? messages.searchingButton : messages.submit}
        </button>
      </div>

      <p className={styles.status} role="status" aria-live="polite">
        {searching ? messages.searching : ""}
      </p>
      {error ? (
        <StatusAlert
          message={error}
          retryLabel={messages.retry}
          onRetry={onRetry}
          disabled={searching}
        />
      ) : null}
    </form>
  );
}
