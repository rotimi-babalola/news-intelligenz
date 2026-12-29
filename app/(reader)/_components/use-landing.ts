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
  landingReducer,
  toErrorCode,
  type LandingState,
  type SelectResponse,
} from "./landing-state";

export type LandingController = {
  state: LandingState;
  language: Locale;
  messages: LandingMessages;
  quotaMessages: QuotaMessages;
  disclaimer: DisclaimerMessages;
  theme: Theme;
  notice: StatusNotice | null;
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
}: {
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
} = {}): LandingController {
  const router = useRouter();
  const { language, chooseLanguage } = useLanguage();
  const { theme, chooseTheme } = useTheme();
  const [state, dispatch] = useReducer(landingReducer, undefined, () =>
    initialLandingState(readSyncLandingDraft()),
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const composingRef = useRef(false);
  // A search can resolve after the language toggle changes during the request.
  const languageRef = useRef(language);
  languageRef.current = language;

  useEffect(() => {
    router.prefetch("/ask");
    if (!readSyncLandingDraft()) {
      const stored = readStoredLandingDraft();
      if (stored) dispatch({ type: "draftRestored", value: stored });
    }
    return () => abortRef.current?.abort();
  }, [router]);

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

  const startSearch = () => {
    if (isNavigating(state)) return;
    if (isSearching(state)) {
      void search(state.question.trim());
      return;
    }
    if (!canSearch(state)) {
      dispatch({ type: "submitEmpty" });
      inputRef.current?.focus();
      return;
    }
    dispatch({ type: "searchStarted" });
    void search(state.question.trim());
  };

  const changeQuestion = (value: string) => {
    if (isSearching(state)) abortRef.current?.abort();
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

  let notice: StatusNotice | null = null;
  if (paused) {
    notice = { message: copy.errors.service_paused, role: "status" };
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
              onRetry: startSearch,
              disabled: busy,
            },
          }
        : {}),
    };
  } else if (errorCode === "service_paused") {
    notice = { message: copy.errors[errorCode], role: "status" };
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
        onRetry: startSearch,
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
    inputRef,
    onQuestionChange: changeQuestion,
    onSubmit: (event) => {
      event.preventDefault();
      if (composingRef.current || paused) return;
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
