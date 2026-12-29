"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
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
import type { StatusNotice } from "./status-alert";
import {
  readStoredLandingDraft,
  readSyncLandingDraft,
  saveLandingDraft,
} from "./landing-draft";
import {
  canSearch,
  currentError,
  initialLandingState,
  isBusy,
  isNavigating,
  isSearching,
  isVerifying,
  landingReducer,
  toErrorCode,
  type LandingState,
  type SelectResponse,
} from "./landing-state";
import type {
  TurnstileErrorKind,
  TurnstileWidgetHandle,
} from "./turnstile-widget";

const VERIFY_WAIT_TIMEOUT_MS = 15_000;

type WidgetSlot =
  | { status: "pending" }
  | { status: "interactive" }
  | { status: "ready"; token: string }
  | { status: "needs_reset" }
  | { status: "failed" }
  | { status: "unavailable" };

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
    initialLandingState(readSyncLandingDraft()),
  );
  // Tracks whether the current browser session holds a verified cookie so the
  // widget only mounts when verification is needed or after cookie expiry.
  const [verified, setVerified] = useState(
    () =>
      verification.status === "not_required" ||
      verification.status === "verified",
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const widgetRef = useRef<TurnstileWidgetHandle>(null);
  const abortRef = useRef<AbortController | null>(null);
  const composingRef = useRef(false);
  const widgetSlotRef = useRef<WidgetSlot>({ status: "pending" });
  // Keep latest state and search handler reachable from stable Turnstile callbacks.
  const stateRef = useRef(state);
  stateRef.current = state;
  const languageRef = useRef(language);
  languageRef.current = language;
  const searchRef = useRef<(query: string, turnstileToken?: string) => void>(
    () => {},
  );

  useEffect(() => {
    router.prefetch("/ask");
    if (!readSyncLandingDraft()) {
      const stored = readStoredLandingDraft();
      if (stored) dispatch({ type: "draftRestored", value: stored });
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [router]);

  const waitingNonInteractive =
    state.status === "verifying" && !state.interactive;
  useEffect(() => {
    if (!waitingNonInteractive) return;
    const timer = setTimeout(() => {
      dispatch({ type: "verificationFailed", error: "verification_required" });
    }, VERIFY_WAIT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waitingNonInteractive]);

  const hasWidgetConfig =
    verification.status === "required" || verification.status === "verified";
  const verificationUnavailable =
    !paused && verification.status === "unavailable";
  const shouldMountWidget = !paused && hasWidgetConfig && !verified;

  // The landing resolves the capped set so /ask starts with the same records a
  // cold /ask would resolve. Zero proceedings still navigates: /ask abstains
  // with the limitation copy.
  const goToAnswer = (
    proceedingApiIds: string[],
    question: string,
    requestLanguage: Locale,
  ) => {
    const trimmed = question.trim();
    saveLandingDraft(trimmed);
    const params = new URLSearchParams({ q: trimmed });
    for (const apiId of proceedingApiIds) params.append("p", apiId);
    params.set("l", requestLanguage);
    router.push(`/ask?${params.toString()}`);
  };

  async function search(query: string, turnstileToken?: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestLanguage = languageRef.current;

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
            initialQuota
              ? { remaining: 0, limit: initialQuota.limit }
              : { remaining: 0 },
          );
        }
        if (
          (error === "verification_required" ||
            error === "verification_failed") &&
          hasWidgetConfig
        ) {
          if (verified) {
            setVerified(false);
            widgetSlotRef.current = { status: "pending" };
          } else {
            widgetSlotRef.current = { status: "needs_reset" };
          }
        }
        dispatch({
          type: "searchFailed",
          error,
          ...(rateLimitReason ? { rateLimitReason } : {}),
        });
        return;
      }

      setVerified(true);
      dispatch({ type: "searchSucceeded" });
      goToAnswer(payload.proceedingApiIds, query, requestLanguage);
    } catch (cause) {
      if (
        controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError")
      )
        return;
      dispatch({ type: "searchFailed", error: "network" });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }
  searchRef.current = (query, token) => {
    void search(query, token);
  };

  const startSearch = (forceReset = false) => {
    if (paused || verificationUnavailable || isNavigating(state)) return;
    if (isSearching(state)) {
      void search(state.question.trim());
      return;
    }
    if (isVerifying(state)) return;
    if (!canSearch(state)) {
      dispatch({ type: "submitEmpty" });
      inputRef.current?.focus();
      return;
    }
    const query = state.question.trim();
    if (shouldMountWidget) {
      const slot = widgetSlotRef.current;
      if (slot.status === "ready" && !forceReset) {
        widgetSlotRef.current = { status: "needs_reset" };
        dispatch({ type: "searchStarted" });
        void search(query, slot.token);
        return;
      }
      if (slot.status === "unavailable" && !forceReset) {
        dispatch({
          type: "verificationFailed",
          error: "verification_unavailable",
        });
        return;
      }
      if (slot.status === "interactive" && !forceReset) {
        dispatch({ type: "verificationStarted", interactive: true });
        return;
      }
      dispatch({ type: "verificationStarted" });
      if (
        forceReset ||
        slot.status === "needs_reset" ||
        slot.status === "failed" ||
        slot.status === "unavailable"
      ) {
        widgetSlotRef.current = { status: "pending" };
        widgetRef.current?.reset();
      }
      return;
    }
    dispatch({ type: "searchStarted" });
    void search(query);
  };

  const onVerificationToken = useCallback((token: string) => {
    if (stateRef.current.status === "verifying") {
      widgetSlotRef.current = { status: "needs_reset" };
      const query = stateRef.current.question.trim();
      dispatch({ type: "verificationSucceeded" });
      searchRef.current(query, token);
      return;
    }
    widgetSlotRef.current = { status: "ready", token };
  }, []);

  const onVerificationBeforeInteractive = useCallback(() => {
    widgetSlotRef.current = { status: "interactive" };
    if (stateRef.current.status === "verifying") {
      dispatch({ type: "verificationInteractive" });
    }
  }, []);

  const onVerificationExpired = useCallback(() => {
    widgetSlotRef.current = { status: "needs_reset" };
    if (stateRef.current.status === "verifying") {
      dispatch({ type: "verificationFailed", error: "verification_expired" });
    }
  }, []);

  const onVerificationError = useCallback((kind: TurnstileErrorKind) => {
    widgetSlotRef.current = { status: kind };
    if (stateRef.current.status === "verifying") {
      dispatch({
        type: "verificationFailed",
        error:
          kind === "unavailable"
            ? "verification_unavailable"
            : "verification_failed",
      });
    }
  }, []);

  const changeQuestion = (value: string) => {
    if (isSearching(state) || isVerifying(state)) {
      abortRef.current?.abort();
    }
    dispatch({ type: "questionChanged", value });
  };

  const chooseExample = (value: string) => {
    changeQuestion(value);
    inputRef.current?.focus();
  };

  const handleLanguageChange = (nextLanguage: Locale) => {
    if (shouldMountWidget && nextLanguage !== language) {
      widgetSlotRef.current = { status: "pending" };
    }
    chooseLanguage(nextLanguage);
  };

  const handleThemeChange = (nextTheme: Theme) => {
    if (shouldMountWidget && nextTheme !== theme) {
      widgetSlotRef.current = { status: "pending" };
    }
    chooseTheme(nextTheme);
  };

  const copy = catalog[language].landing;
  const quotaMessages = catalog[language].quota;
  const errorCode = currentError(state);
  const busy = isBusy(state);
  const retryFromError = () => {
    startSearch(errorCode === "verification_unavailable");
  };

  let notice: StatusNotice | null = null;
  if (paused) {
    notice = { message: copy.errors.service_paused, role: "status" };
  } else if (verificationUnavailable) {
    notice = { message: copy.errors.verification_unavailable, role: "status" };
  } else if (state.status === "verifying" && state.interactive) {
    notice = {
      message: catalog[language].verification.errors.verification_required,
      role: "status",
    };
  } else if (errorCode === "rate_limited") {
    const reason =
      state.status === "idle" && state.rateLimitReason
        ? state.rateLimitReason
        : "capacity";
    notice = {
      message: quotaMessages.rateLimits[reason],
      role: "status",
      ...(isRetryableRateLimitReason(reason)
        ? {
            action: {
              kind: "retry" as const,
              label: copy.retry,
              onRetry: retryFromError,
              disabled: busy,
            },
          }
        : {}),
    };
  } else if (errorCode === "service_paused") {
    notice = { message: copy.errors[errorCode], role: "status" };
  } else if (errorCode === "verification_unavailable") {
    notice = {
      message: copy.errors.verification_unavailable,
      role: "status",
      action: {
        kind: "retry",
        label: copy.retry,
        onRetry: retryFromError,
        disabled: busy,
      },
    };
  } else if (errorCode === "unauthorized") {
    notice = {
      message: copy.errors.unauthorized,
      role: "alert",
      action: { kind: "link", href: "/access", label: copy.accessLink },
    };
  } else if (errorCode) {
    notice = {
      message: copy.errors[errorCode],
      role: "alert",
      action: {
        kind: "retry",
        label: copy.retry,
        onRetry: retryFromError,
        disabled: busy,
      },
    };
  }

  return {
    state,
    language,
    messages: copy,
    quotaMessages,
    disclaimer: catalog[language].disclaimer,
    theme,
    notice,
    submitDisabled: busy || paused || verificationUnavailable,
    verificationWidget:
      shouldMountWidget && hasWidgetConfig
        ? {
            ref: widgetRef,
            siteKey: verification.siteKey,
            action: verification.action,
            onToken: onVerificationToken,
            onExpired: onVerificationExpired,
            onError: onVerificationError,
            onBeforeInteractive: onVerificationBeforeInteractive,
          }
        : null,
    inputRef,
    onQuestionChange: changeQuestion,
    onSubmit: (event) => {
      event.preventDefault();
      if (composingRef.current || paused || verificationUnavailable) return;
      startSearch();
    },
    onExample: chooseExample,
    onLanguageChange: handleLanguageChange,
    onThemeChange: handleThemeChange,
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
      )
        event.preventDefault();
    },
  };
}
