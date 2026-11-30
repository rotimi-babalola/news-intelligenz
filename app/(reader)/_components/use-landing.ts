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
  type LandingMessages,
  type Locale,
} from "../../../src/i18n";
import { useLanguage } from "../../../src/i18n/use-language";
import {
  canSearch,
  currentError,
  initialLandingState,
  isSearching,
  landingReducer,
  toErrorCode,
  type Candidate,
  type LandingState,
  type SelectResponse,
} from "./landing-state";

export type LandingController = {
  state: LandingState;
  language: Locale;
  messages: LandingMessages;
  error: string | null;
  recordNote: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  onQuestionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onRetry: () => void;
  onExample: (value: string) => void;
  onLanguageChange: (language: Locale) => void;
  onPickerOpenChange: (open: boolean) => void;
  onChooseCandidate: (apiId: string) => void;
  onRestoreFocus: () => HTMLElement | null;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
};

export function useLanding(): LandingController {
  const router = useRouter();
  const { language, chooseLanguage } = useLanguage();
  const [state, dispatch] = useReducer(landingReducer, initialLandingState());
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const composingRef = useRef(false);
  // A search can resolve after the language toggle changes during the request.
  const languageRef = useRef(language);
  languageRef.current = language;

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const goToAnswer = (
    candidate: Candidate,
    question: string,
    locale: Locale,
  ) => {
    const params = new URLSearchParams({
      q: question.trim(),
      p: candidate.apiId,
      l: locale,
    });
    router.push(`/ask?${params.toString()}`);
  };

  async function search(query: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/select", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: query }),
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

      if (payload.kind === "candidates") {
        dispatch({ type: "searchSucceeded", candidates: payload.candidates });
        return;
      }

      dispatch({ type: "searchSelected" });
      goToAnswer(payload.proceeding, query, languageRef.current);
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

  const chooseCandidate = (apiId: string) => {
    if (state.status !== "picker") return;
    const candidate = state.candidates.find((item) => item.apiId === apiId);
    if (!candidate) return;
    goToAnswer(candidate, state.question, language);
  };

  const copy = catalog[language].landing;
  const errorCode = currentError(state);

  return {
    state,
    language,
    messages: copy,
    error: errorCode ? copy.errors[errorCode] : null,
    recordNote: copy.recordNote,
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
    onPickerOpenChange: (open) => {
      if (!open) dispatch({ type: "pickerDismissed" });
    },
    onChooseCandidate: chooseCandidate,
    onRestoreFocus: () => inputRef.current,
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
