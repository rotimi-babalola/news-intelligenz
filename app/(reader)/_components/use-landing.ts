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
} from "../../../src/i18n";
import { useLanguage } from "../../../src/i18n/use-language";
import type { Theme } from "../../../src/theme";
import { useTheme } from "../../theme-provider";
import type { AlertAction } from "./status-alert";
import {
  readStoredLandingDraft,
  readSyncLandingDraft,
  saveLandingDraft,
} from "./landing-draft";
import {
  canSearch,
  currentError,
  initialLandingState,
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
  disclaimer: DisclaimerMessages;
  theme: Theme;
  error: string | null;
  errorAction?: AlertAction;
  errorRole: "alert" | "status";
  errorShowRetry: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onQuestionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onRetry: () => void;
  onExample: (value: string) => void;
  onLanguageChange: (language: Locale) => void;
  onThemeChange: (theme: Theme) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
};

export function useLanding(): LandingController {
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
        dispatch({
          type: "searchFailed",
          error: toErrorCode(
            payload && "error" in payload ? payload.error.code : undefined,
          ),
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
  const errorCode = currentError(state);

  const isCalmNotice =
    errorCode === "rate_limited" || errorCode === "service_paused";

  return {
    state,
    language,
    messages: copy,
    disclaimer: catalog[language].disclaimer,
    theme,
    error: errorCode ? copy.errors[errorCode] : null,
    errorAction:
      errorCode === "unauthorized"
        ? { href: "/access", label: copy.accessLink }
        : undefined,
    errorRole: isCalmNotice ? "status" : "alert",
    errorShowRetry: !isCalmNotice,
    inputRef,
    onQuestionChange: changeQuestion,
    onSubmit: (event) => {
      event.preventDefault();
      if (composingRef.current) return;
      startSearch();
    },
    onRetry: startSearch,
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
