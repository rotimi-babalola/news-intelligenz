import type { FormEvent } from "react";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import type { AskMessages, Locale } from "../../../src/i18n";
import styles from "./ask.module.css";
import { BackToTop } from "./back-to-top";

type FollowUpFormProps = {
  language: Locale;
  messages: AskMessages;
  label: string;
  placeholder: string;
  busy: boolean;
  busyStatus: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  // Controlled draft for the pinned follow-up island; omitted for the simple
  // uncontrolled GET navigation form.
  value?: string;
  onValueChange?: (value: string) => void;
  required?: boolean;
  pinnedProceedingIds?: string[];
};

export function FollowUpForm({
  language,
  messages,
  label,
  placeholder,
  busy,
  busyStatus,
  onSubmit,
  value,
  onValueChange,
  required = false,
  pinnedProceedingIds,
}: FollowUpFormProps) {
  return (
    <>
      <form
        className={styles.form}
        action="/ask"
        method="get"
        onSubmit={onSubmit}
        aria-busy={busy}
      >
        <label className={styles.formLabel} htmlFor="follow-up-question">
          {label}
        </label>
        <div className={styles.formRow}>
          <input
            id="follow-up-question"
            className={styles.input}
            type="text"
            name="q"
            value={value}
            onChange={
              onValueChange
                ? (event) => onValueChange(event.target.value)
                : undefined
            }
            placeholder={placeholder}
            maxLength={MAX_BRIEF_QUESTION_LENGTH}
            autoComplete="off"
            required={required}
            disabled={busy}
          />
          <input type="hidden" name="l" value={language} />
          {pinnedProceedingIds?.map((apiId) => (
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
        {busy ? busyStatus : messages.followUp.help}
      </p>
      <div className={styles.backToTopRow}>
        <BackToTop label={messages.backToTop} />
      </div>
    </>
  );
}
