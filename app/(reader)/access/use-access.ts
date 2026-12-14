"use client";

import {
  useEffect,
  useReducer,
  useRef,
  type FormEvent,
  type RefObject,
} from "react";
import {
  messages as catalog,
  type AccessMessages,
  type Locale,
} from "../../../src/i18n";
import { useLanguage } from "../../../src/i18n/use-language";
import type { Theme } from "../../../src/theme";
import { useTheme } from "../../theme-provider";
import {
  accessReducer,
  initialAccessState,
  toAccessErrorCode,
  type AccessErrorCode,
  type AccessState,
} from "./access-state";

export type AccessController = {
  state: AccessState;
  nextPath: string;
  hasActiveSession: boolean;
  paused: boolean;
  language: Locale;
  messages: AccessMessages;
  theme: Theme;
  error: string | null;
  errorRole: "alert" | "status";
  inputRef: RefObject<HTMLInputElement | null>;
  onCodeChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onSignOut: (event: FormEvent<HTMLFormElement>) => void;
  onLanguageChange: (language: Locale) => void;
  onThemeChange: (theme: Theme) => void;
};

type AccessResponse =
  | { kind: "authorized"; next: string }
  | { error: { code?: string; message?: string } };

export function useAccess({
  nextPath,
  initialError,
  initialLocale,
  hasActiveSession,
  paused = false,
}: {
  nextPath: string;
  initialError: AccessErrorCode | null;
  initialLocale: Locale;
  hasActiveSession: boolean;
  paused?: boolean;
}): AccessController {
  const { language, chooseLanguage } = useLanguage(initialLocale);
  const { theme, chooseTheme } = useTheme();
  const [state, dispatch] = useReducer(
    accessReducer,
    initialError,
    initialAccessState,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function submitCode(rawCode: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: rawCode.trim(), next: nextPath }),
        signal: controller.signal,
      });
      const payload = (await response
        .json()
        .catch(() => null)) as AccessResponse | null;
      if (controller.signal.aborted) return;

      if (!response.ok || !payload || "error" in payload) {
        dispatch({
          type: "submitFailed",
          error: toAccessErrorCode(
            payload && "error" in payload ? payload.error.code : undefined,
          ),
        });
        inputRef.current?.focus();
        return;
      }
      window.location.assign(payload.next || "/");
    } catch (cause) {
      if (
        controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError")
      ) {
        return;
      }
      dispatch({ type: "submitFailed", error: "unavailable" });
      inputRef.current?.focus();
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function submitSignOut() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/access", {
        method: "DELETE",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      if (!response.ok) {
        dispatch({ type: "signOutFailed", error: "unavailable" });
        return;
      }
      window.location.assign("/access");
    } catch (cause) {
      if (
        controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError")
      ) {
        return;
      }
      dispatch({ type: "signOutFailed", error: "unavailable" });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  const copy = catalog[language].access;
  const errorCode = paused
    ? "service_paused"
    : state.status === "idle"
      ? state.error
      : null;

  return {
    state,
    nextPath,
    hasActiveSession,
    paused,
    language,
    messages: copy,
    theme,
    error: errorCode ? copy.errors[errorCode] : null,
    errorRole: errorCode === "service_paused" ? "status" : "alert",
    inputRef,
    onCodeChange: (value) => dispatch({ type: "codeChanged", value }),
    onSubmit: (event) => {
      event.preventDefault();
      if (paused || state.status !== "idle") return;
      if (!state.code.trim()) {
        dispatch({ type: "submitStarted" });
        inputRef.current?.focus();
        return;
      }
      dispatch({ type: "submitStarted" });
      void submitCode(state.code);
    },
    onSignOut: (event) => {
      event.preventDefault();
      if (state.status !== "idle") return;
      dispatch({ type: "signOutStarted" });
      void submitSignOut();
    },
    onLanguageChange: chooseLanguage,
    onThemeChange: chooseTheme,
  };
}
