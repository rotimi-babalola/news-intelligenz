"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { VerificationErrorCode } from "../../../src/i18n";
import {
  exchangeVerificationToken,
  type TurnstileErrorKind,
} from "../_components/verify-human-client";
import {
  initialVerificationState,
  toVerificationErrorCode,
  verificationReducer,
  type VerificationState,
} from "./verification-state";

export function useAskVerification() {
  const [state, dispatch] = useReducer(
    verificationReducer,
    undefined,
    initialVerificationState,
  );
  // Incrementing counter resets the Turnstile widget cleanly after failure, expiry, or retry.
  const [widgetResetCount, setWidgetResetCount] = useState(0);
  // Tracks client hydration so the JS-only "Checking your browser…" status never
  // renders statically above the <noscript> fallback when JavaScript is disabled.
  const [mounted, setMounted] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const pendingTokenRef = useRef<string | null>(null);
  const stateRef = useRef<VerificationState>(state);
  stateRef.current = state;

  useEffect(() => {
    setMounted(true);
    return () => abortRef.current?.abort();
  }, []);

  const resetWidget = useCallback(() => {
    pendingTokenRef.current = null;
    setWidgetResetCount((count) => count + 1);
  }, []);

  const exchangeToken = useCallback(
    async (token: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      dispatch({ type: "tokenSubmitted" });

      try {
        const result = await exchangeVerificationToken(
          token,
          controller.signal,
        );
        if (result.ok) {
          // Reload the exact original /ask URL so all query parameters (q, l, m, a, p) stay intact.
          window.location.replace(window.location.href);
          return;
        }
        if (result.aborted) return;
        const error: VerificationErrorCode = toVerificationErrorCode(
          result.code,
        );
        resetWidget();
        dispatch({ type: "failed", error });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [resetWidget],
  );

  const onToken = useCallback(
    (token: string) => {
      if (stateRef.current.status === "error") {
        // Hold any post-reset token until the reader clicks Retry to avoid
        // silently auto-retrying against /api/verify-human in a loop.
        pendingTokenRef.current = token;
        return;
      }
      if (stateRef.current.status === "verifying") return;
      void exchangeToken(token);
    },
    [exchangeToken],
  );

  const onExpired = useCallback(() => {
    resetWidget();
    dispatch({ type: "failed", error: "verification_expired" });
  }, [resetWidget]);

  const onError = useCallback((kind: TurnstileErrorKind) => {
    pendingTokenRef.current = null;
    // Do not auto-reset on "unavailable" (script load failure) or repeated
    // widget errors; let the reader explicitly retry so nothing loops.
    if (kind !== "unavailable") {
      setWidgetResetCount((count) => count + 1);
    }
    dispatch({
      type: "failed",
      error:
        kind === "unavailable"
          ? "verification_unavailable"
          : "verification_failed",
    });
  }, []);

  const onRetry = useCallback(() => {
    abortRef.current?.abort();
    dispatch({ type: "retryRequested" });
    const readyToken = pendingTokenRef.current;
    if (readyToken) {
      pendingTokenRef.current = null;
      void exchangeToken(readyToken);
      return;
    }
    resetWidget();
  }, [exchangeToken, resetWidget]);

  return {
    state,
    mounted,
    widgetResetCount,
    onToken,
    onExpired,
    onError,
    onRetry,
  };
}
