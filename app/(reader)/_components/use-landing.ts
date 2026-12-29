"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useReducer,
  useRef,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  messages as catalog,
  type DisclaimerMessages,
  type LandingMessages,
  type Locale,
  type QuotaMessages,
} from "../../../src/i18n";
import { useLanguage } from "../../../src/i18n/use-language";
import type { PersonalDailyQuota } from "../../../src/reader/access";
import {
  isRetryableRateLimitReason,
  resolveRateLimitReason,
} from "../../../src/reader/access-policy";
import type { PageBotVerificationState } from "../../../src/reader/bot-verification";
import type { Theme } from "../../../src/theme";
import { useTheme } from "../../theme-provider";
import { dispatchQuotaUpdate } from "./daily-quota-counter";
import {
  readStoredLandingDraft,
  readSyncLandingDraft,
  saveLandingDraft,
} from "./landing-draft";
import {
  currentError,
  initialLandingState,
  isBusy,
  landingReducer,
  toErrorCode,
  type LandingState,
  type SelectResponse,
} from "./landing-state";
import type { StatusNotice } from "./status-alert";
import type {
  TurnstileErrorKind,
  TurnstileWidgetHandle,
} from "./turnstile-widget";

const VERIFY_WAIT_TIMEOUT_MS = 15_000;

export type LandingController = {
  state: LandingState;
  language: Locale;
  messages: LandingMessages;
  quotaMessages: QuotaMessages;
  disclaimer: DisclaimerMessages;
  theme: Theme;
  notice: StatusNotice | null;
  submitDisabled: boolean;
  verificationWidget: {
    ref: RefObject<TurnstileWidgetHandle | null>;
    siteKey: string;
    action: string;
    onToken: (token: string) => void;
    onExpired: () => void;
    onError: (kind: TurnstileErrorKind) => void;
    onBeforeInteractive: () => void;
  } | null;
  inputRef: RefObject<HTMLInputElement | null>;
  onQuestionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onExample: (value: string) => void;
  onLanguageChange: (language: Locale) => void;
  onThemeChange: (theme: Theme) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
};

function buildLandingNotice({
  state,
  language,
  paused,
  verificationUnavailable,
  onRetry,
}: {
  state: LandingState;
  language: Locale;
  paused: boolean;
  verificationUnavailable: boolean;
  onRetry: () => void;
}): StatusNotice | null {
  const copy = catalog[language].landing;
  const quotaMessages = catalog[language].quota;
  const errorCode = currentError(state);
  const busy = isBusy(state);

  if (paused) {
    return { message: copy.errors.service_paused, role: "status" };
  }
  if (verificationUnavailable) {
    return { message: copy.errors.verification_unavailable, role: "status" };
  }
  if (state.activity.status === "verifying" && state.activity.interactive) {
    return {
      message: catalog[language].verification.errors.verification_required,
      role: "status",
    };
  }
  if (!errorCode) return null;

  if (errorCode === "rate_limited") {
    const reason =
      state.activity.status === "idle" && state.activity.rateLimitReason
        ? state.activity.rateLimitReason
        : "capacity";
    return {
      message: quotaMessages.rateLimits[reason],
      role: "status",
      ...(isRetryableRateLimitReason(reason)
        ? {
            action: {
              kind: "retry" as const,
              label: copy.retry,
              onRetry,
              disabled: busy,
            },
          }
        : {}),
    };
  }
  if (errorCode === "service_paused") {
    return { message: copy.errors.service_paused, role: "status" };
  }
  if (errorCode === "unauthorized") {
    return {
      message: copy.errors.unauthorized,
      role: "alert",
      action: { kind: "link", href: "/access", label: copy.accessLink },
    };
  }
  return {
    message: copy.errors[errorCode],
    role: errorCode === "verification_unavailable" ? "status" : "alert",
    action: {
      kind: "retry",
      label: copy.retry,
      onRetry,
      disabled: busy,
    },
  };
}

export function useLanding({
  paused = false,
  initialQuota = null,
  verification = { status: "not_required" },
}: {
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
  verification?: PageBotVerificationState;
} = {}): LandingController {
  const router = useRouter();
  const { language, chooseLanguage } = useLanguage();
  const { theme, chooseTheme } = useTheme();
  const [state, dispatch] = useReducer(landingReducer, undefined, () =>
    initialLandingState(readSyncLandingDraft(), verification),
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const widgetRef = useRef<TurnstileWidgetHandle>(null);
  const composingRef = useRef(false);
  // Capture the active language when a search starts without aborting on toggle.
  const languageRef = useRef(language);
  languageRef.current = language;

  const initialQuotaLimit = initialQuota?.limit;
  const hasWidgetConfig =
    verification.status === "required" || verification.status === "verified";
  const verificationUnavailable =
    !paused && verification.status === "unavailable";
  const shouldMountWidget =
    !paused &&
    hasWidgetConfig &&
    state.widget.status !== "not_required" &&
    state.widget.status !== "verified";

  useEffect(() => {
    router.prefetch("/ask");
    if (!readSyncLandingDraft()) {
      const stored = readStoredLandingDraft();
      if (stored) dispatch({ type: "draftRestored", value: stored });
    }
  }, [router]);

  const waitingNonInteractive =
    state.activity.status === "verifying" && !state.activity.interactive;
  useEffect(() => {
    if (!waitingNonInteractive) return;
    const timer = setTimeout(() => {
      dispatch({ type: "verificationTimedOut" });
    }, VERIFY_WAIT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waitingNonInteractive]);

  useEffect(() => {
    if (state.widgetResetNonce === 0) return;
    widgetRef.current?.reset();
  }, [state.widgetResetNonce]);

  const searching =
    state.activity.status === "searching" ? state.activity : null;
  useEffect(() => {
    if (!searching) return;
    const { requestId, query, turnstileToken } = searching;
    const requestLanguage = languageRef.current;
    const controller = new AbortController();

    async function run() {
      try {
        const response = await fetch("/api/select", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            question: query,
            language: requestLanguage,
            ...(turnstileToken ? { turnstileToken } : {}),
          }),
          signal: controller.signal,
        });
        const payload = (await response
          .json()
          .catch(() => null)) as SelectResponse | null;
        if (controller.signal.aborted) return;

        if (!response.ok || !payload || "error" in payload) {
          const error = toErrorCode(
            payload && "error" in payload ? payload.error.code : undefined,
          );
          const rateLimitReason =
            error === "rate_limited"
              ? resolveRateLimitReason(
                  payload && "error" in payload
                    ? payload.error.reason
                    : undefined,
                )
              : undefined;
          if (rateLimitReason === "personal_daily") {
            dispatchQuotaUpdate(
              initialQuotaLimit !== undefined
                ? { remaining: 0, limit: initialQuotaLimit }
                : { remaining: 0 },
            );
          }
          dispatch({
            type: "searchFailed",
            requestId,
            error,
            ...(rateLimitReason ? { rateLimitReason } : {}),
          });
          return;
        }

        // The landing resolves the capped set so /ask starts with the same
        // records a cold /ask would resolve. Zero proceedings still navigates.
        saveLandingDraft(query);
        const params = new URLSearchParams({ q: query });
        for (const apiId of payload.proceedingApiIds) params.append("p", apiId);
        params.set("l", requestLanguage);
        dispatch({ type: "searchSucceeded", requestId });
        router.push(`/ask?${params.toString()}`);
      } catch (cause) {
        if (
          controller.signal.aborted ||
          (cause instanceof DOMException && cause.name === "AbortError")
        ) {
          return;
        }
        dispatch({ type: "searchFailed", requestId, error: "network" });
      }
    }

    void run();
    return () => controller.abort();
  }, [searching, initialQuotaLimit, router]);

  const submit = (forceWidgetReset = false) => {
    if (paused || verificationUnavailable) return;
    if (state.activity.status === "idle" && !state.question.trim()) {
      inputRef.current?.focus();
    }
    dispatch({ type: "submitRequested", forceWidgetReset });
  };

  const errorCode = currentError(state);
  const notice = buildLandingNotice({
    state,
    language,
    paused,
    verificationUnavailable,
    onRetry: () =>
      submit(
        errorCode === "verification_unavailable" ||
          (errorCode === "verification_required" &&
            state.widget.status === "pending"),
      ),
  });

  const changeQuestion = (value: string) => {
    dispatch({ type: "questionChanged", value });
  };

  return {
    state,
    language,
    messages: catalog[language].landing,
    quotaMessages: catalog[language].quota,
    disclaimer: catalog[language].disclaimer,
    theme,
    notice,
    submitDisabled: isBusy(state) || paused || verificationUnavailable,
    verificationWidget:
      shouldMountWidget && hasWidgetConfig
        ? {
            ref: widgetRef,
            siteKey: verification.siteKey,
            action: verification.action,
            onToken: (token) =>
              dispatch({ type: "widgetTokenReceived", token }),
            onExpired: () => dispatch({ type: "widgetExpired" }),
            onError: (kind) => dispatch({ type: "widgetErrored", kind }),
            onBeforeInteractive: () => dispatch({ type: "widgetInteractive" }),
          }
        : null,
    inputRef,
    onQuestionChange: changeQuestion,
    onSubmit: (event) => {
      event.preventDefault();
      if (composingRef.current || paused || verificationUnavailable) return;
      submit();
    },
    onExample: (value) => {
      changeQuestion(value);
      inputRef.current?.focus();
    },
    onLanguageChange: (nextLanguage) => {
      if (shouldMountWidget && nextLanguage !== language) {
        dispatch({ type: "widgetRemounted" });
      }
      chooseLanguage(nextLanguage);
    },
    onThemeChange: (nextTheme) => {
      if (shouldMountWidget && nextTheme !== theme) {
        dispatch({ type: "widgetRemounted" });
      }
      chooseTheme(nextTheme);
    },
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      composingRef.current = false;
    },
    onKeyDown: (event) => {
      if (
        event.key === "Enter" &&
        (composingRef.current || event.nativeEvent.isComposing)
      ) {
        event.preventDefault();
      }
    },
  };
}
