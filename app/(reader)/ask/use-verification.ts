"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { VerificationErrorCode } from "../../../src/i18n";
import type {
  TurnstileErrorKind,
  TurnstileWidgetHandle,
} from "../_components/turnstile-widget";
import {
  initialVerificationState,
  toVerificationErrorCode,
  verificationReducer,
  type VerificationState,
} from "./verification-state";

type VerifyHumanApiResponse =
  | { kind: "verified" }
  | { error: { code: string; reason?: string; message: string } };

type ExchangeResult =
  | { ok: true }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; code: string | undefined };

async function exchangeVerificationToken(
  token: string,
  signal: AbortSignal,
): Promise<ExchangeResult> {
  try {
    const response = await fetch("/api/verify-human", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal,
    });
    const payload = (await response
      .json()
      .catch(() => null)) as VerifyHumanApiResponse | null;

    if (!response.ok || !payload || "error" in payload) {
      return {
        ok: false,
        aborted: false,
        code: payload && "error" in payload ? payload.error.code : undefined,
      };
    }

    return { ok: true };
  } catch (cause) {
    if (
      signal.aborted ||
      (cause instanceof DOMException && cause.name === "AbortError")
    ) {
      return { ok: false, aborted: true };
    }
    return { ok: false, aborted: false, code: "network" };
  }
}

export function useAskVerification() {
  const [state, dispatch] = useReducer(
    verificationReducer,
    undefined,
    initialVerificationState,
  );
  // Tracks client hydration so the JS-only "Checking your browser…" status never
  // renders statically above the <noscript> fallback when JavaScript is disabled.
  const [mounted, setMounted] = useState(false);
  const widgetRef = useRef<TurnstileWidgetHandle>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingTokenRef = useRef<string | null>(null);
  const stateRef = useRef<VerificationState>(state);
  stateRef.current = state;

  useEffect(() => {
    setMounted(true);
    return () => abortRef.current?.abort();
  }, []);

  const exchangeToken = useCallback(async (token: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    stateRef.current = { status: "verifying" };
    dispatch({ type: "tokenSubmitted" });

    try {
      const result = await exchangeVerificationToken(token, controller.signal);
      if (result.ok) {
        // Reload from the server while preserving path, query params, and #fragment.
        window.location.reload();
        return;
      }
      if (result.aborted) return;
      const error: VerificationErrorCode = toVerificationErrorCode(result.code);
      stateRef.current = { status: "error", error };
      dispatch({ type: "failed", error });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, []);

  const onToken = useCallback(
    (token: string) => {
      if (stateRef.current.status === "error") {
        // Hold any post-remount token until the reader clicks Retry so nothing
        // silently auto-retries against /api/verify-human in a loop.
        pendingTokenRef.current = token;
        return;
      }
      if (stateRef.current.status === "verifying") return;
      void exchangeToken(token);
    },
    [exchangeToken],
  );

  const onExpired = useCallback(() => {
    pendingTokenRef.current = null;
    if (stateRef.current.status !== "error") {
      stateRef.current = { status: "error", error: "verification_expired" };
      dispatch({ type: "failed", error: "verification_expired" });
    }
  }, []);

  const onError = useCallback((kind: TurnstileErrorKind) => {
    pendingTokenRef.current = null;
    const error =
      kind === "unavailable"
        ? "verification_unavailable"
        : "verification_failed";
    stateRef.current = { status: "error", error };
    dispatch({ type: "failed", error });
  }, []);

  const onRetry = useCallback(() => {
    abortRef.current?.abort();
    const readyToken = pendingTokenRef.current;
    pendingTokenRef.current = null;
    stateRef.current = { status: "checking" };
    dispatch({ type: "retryRequested" });
    if (readyToken) {
      void exchangeToken(readyToken);
      return;
    }
    widgetRef.current?.reset();
  }, [exchangeToken]);

  return {
    state,
    mounted,
    widgetRef,
    onToken,
    onExpired,
    onError,
    onRetry,
  };
}
