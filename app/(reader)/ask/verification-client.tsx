"use client";

import type { Locale, VerificationMessages } from "../../../src/i18n";
import { useTheme } from "../../theme-provider";
import { TurnstileWidget } from "../_components/turnstile-widget";
import styles from "./verification.module.css";
import { useAskVerification } from "./use-verification";

const CALM_ERROR_CODES = new Set([
  "service_paused",
  "rate_limited",
  "verification_unavailable",
]);

export function AskVerificationClient({
  siteKey,
  action,
  language,
  messages,
}: {
  siteKey: string;
  action: string;
  language: Locale;
  messages: VerificationMessages;
}) {
  const { theme } = useTheme();
  const { state, mounted, widgetRef, onToken, onExpired, onError, onRetry } =
    useAskVerification();

  const statusText = !mounted
    ? ""
    : state.status === "verifying"
      ? messages.verifying
      : state.status === "checking"
        ? messages.checking
        : "";

  const isCalmError =
    state.status === "error" && CALM_ERROR_CODES.has(state.error);

  return (
    <div className={styles.verifyInteractive}>
      <TurnstileWidget
        ref={widgetRef}
        className={styles.verifyWidget}
        siteKey={siteKey}
        action={action}
        language={language}
        theme={theme}
        appearance="always"
        onToken={onToken}
        onExpired={onExpired}
        onError={onError}
      />

      {statusText ? (
        <p className={styles.verifyStatus} role="status" aria-live="polite">
          {statusText}
        </p>
      ) : null}

      {state.status === "error" ? (
        <div
          className={isCalmError ? styles.verifyStatusBox : styles.verifyError}
          role={isCalmError ? "status" : "alert"}
        >
          <span>{messages.errors[state.error]}</span>
          {state.error !== "service_paused" ? (
            <button
              className={styles.verifyRetry}
              type="button"
              onClick={onRetry}
            >
              {messages.retry}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
