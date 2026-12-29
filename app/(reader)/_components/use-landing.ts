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
  exchangeVerificationToken,
  type TurnstileErrorKind,
} from "./verify-human-client";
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
  type LandingVerificationProp,
  type SelectResponse,
} from "./landing-state";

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
    siteKey: string;
    action: string;
    resetCount: number;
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
  verification = { status: "none" },
}: {
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
  verification?: LandingVerificationProp;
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
    () => verification.status === "none" || verification.status === "verified",
  );
  // Incrementing counter triggers Turnstile widget resets on failure/expiry/retry.
  const [widgetResetCount, setWidgetResetCount] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const composingRef = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const scriptUnavailableRef = useRef(false);
  const pendingSubmitRef = useRef(false);
  const verifyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A search or token callback can resolve after language or question changes.
  const languageRef = useRef(language);
  languageRef.current = language;
  const questionRef = useRef(state.question);
  questionRef.current = state.question;

  const clearPendingVerification = useCallback(() => {
    pendingSubmitRef.current = false;
    if (verifyTimeoutRef.current !== null) {
      clearTimeout(verifyTimeoutRef.current);
      verifyTimeoutRef.current = null;
    }
  }, []);

  const resetWidget = useCallback(() => {
    tokenRef.current = null;
    setWidgetResetCount((count) => count + 1);
  }, []);

  useEffect(() => {
    router.prefetch("/ask");
    if (!readSyncLandingDraft()) {
      const stored = readStoredLandingDraft();
      if (stored) dispatch({ type: "draftRestored", value: stored });
    }
    return () => {
      abortRef.current?.abort();
      clearPendingVerification();
    };
  }, [router, clearPendingVerification]);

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

  async function search(query: string) {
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
          setVerified(false);
          resetWidget();
        }
        dispatch({
          type: "searchFailed",
          error,
          ...(rateLimitReason ? { rateLimitReason } : {}),
        });
        return;
      }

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

  async function exchangeTokenAndSearch(token: string, query: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await exchangeVerificationToken(token, controller.signal);
      if (result.ok) {
        setVerified(true);
        dispatch({ type: "verificationSucceeded" });
        void search(query);
        return;
      }
      if (result.aborted) return;
      const error = toErrorCode(result.code);
      const mappedError =
        error === "search_failed" ? "verification_failed" : error;
      const rateLimitReason =
        mappedError === "rate_limited"
          ? resolveRateLimitReason(result.reason)
          : undefined;
      resetWidget();
      dispatch({
        type: "verificationFailed",
        error: mappedError,
        ...(rateLimitReason ? { rateLimitReason } : {}),
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  const startSearch = (forceResetIfUnready = false) => {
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
      if (scriptUnavailableRef.current && !forceResetIfUnready) {
        dispatch({
          type: "verificationFailed",
          error: "verification_unavailable",
        });
        return;
      }
      scriptUnavailableRef.current = false;
      dispatch({ type: "verificationStarted" });
      const readyToken = tokenRef.current;
      if (readyToken) {
        tokenRef.current = null;
        void exchangeTokenAndSearch(readyToken, query);
        return;
      }
      if (forceResetIfUnready) resetWidget();
      clearPendingVerification();
      pendingSubmitRef.current = true;
      verifyTimeoutRef.current = setTimeout(() => {
        clearPendingVerification();
        resetWidget();
        dispatch({
          type: "verificationFailed",
          error: "verification_required",
        });
      }, VERIFY_WAIT_TIMEOUT_MS);
      return;
    }
    dispatch({ type: "searchStarted" });
    void search(query);
  };

  const onVerificationToken = useCallback(
    (token: string) => {
      scriptUnavailableRef.current = false;
      if (pendingSubmitRef.current) {
        clearPendingVerification();
        tokenRef.current = null;
        void exchangeTokenAndSearch(token, questionRef.current.trim());
        return;
      }
      tokenRef.current = token;
    },
    [clearPendingVerification],
  );

  const onVerificationExpired = useCallback(() => {
    const hadIntent =
      pendingSubmitRef.current || questionRef.current.trim().length > 0;
    clearPendingVerification();
    resetWidget();
    if (hadIntent) {
      dispatch({
        type: "verificationFailed",
        error: "verification_expired",
      });
    }
  }, [clearPendingVerification, resetWidget]);

  const onVerificationError = useCallback(
    (kind: TurnstileErrorKind) => {
      const hadIntent =
        pendingSubmitRef.current || questionRef.current.trim().length > 0;
      clearPendingVerification();
      tokenRef.current = null;
      if (kind === "unavailable") {
        // Record failure without auto-resetting so a blocked CDN never loops.
        scriptUnavailableRef.current = true;
      } else {
        setWidgetResetCount((count) => count + 1);
      }
      if (hadIntent) {
        dispatch({
          type: "verificationFailed",
          error:
            kind === "unavailable"
              ? "verification_unavailable"
              : "verification_failed",
        });
      }
    },
    [clearPendingVerification],
  );

  const onVerificationBeforeInteractive = useCallback(() => {
    if (!pendingSubmitRef.current) return;
    clearPendingVerification();
    dispatch({
      type: "verificationFailed",
      error: "verification_required",
    });
  }, [clearPendingVerification]);

  const changeQuestion = (value: string) => {
    if (isSearching(state) || isVerifying(state)) {
      abortRef.current?.abort();
      clearPendingVerification();
    }
    dispatch({ type: "questionChanged", value });
  };

  const chooseExample = (value: string) => {
    changeQuestion(value);
    inputRef.current?.focus();
  };

  const copy = catalog[language].landing;
  const quotaMessages = catalog[language].quota;
  const errorCode = currentError(state);
  const busy = isBusy(state);
  const retryFromError = () => {
    const needsWidgetReset =
      errorCode === "verification_required" ||
      errorCode === "verification_failed" ||
      errorCode === "verification_expired" ||
      errorCode === "verification_unavailable";
    startSearch(needsWidgetReset);
  };

  let notice: StatusNotice | null = null;
  if (paused) {
    notice = { message: copy.errors.service_paused, role: "status" };
  } else if (verificationUnavailable) {
    notice = { message: copy.errors.verification_unavailable, role: "status" };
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
            siteKey: verification.siteKey,
            action: verification.action,
            resetCount: widgetResetCount,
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
    onLanguageChange: chooseLanguage,
    onThemeChange: chooseTheme,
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
