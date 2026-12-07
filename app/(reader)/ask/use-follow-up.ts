import { useEffect, useReducer, useRef } from "react";
import type { Locale } from "../../../src/i18n";
import type { SwitchCandidate } from "../../../src/reader/follow-up";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import {
  followUpReducer,
  initialFollowUpState,
  toFollowUpErrorCode,
} from "./follow-up-state";

type FollowUpApiResponse =
  | { kind: "answer"; answer: ReaderGroupedAnswer }
  | { kind: "switch"; candidate: SwitchCandidate }
  | { error: { code?: string; message?: string } };

function threadStorageKey() {
  return `klarantwort:follow-up:${window.location.pathname}${window.location.search}`;
}

function isReloadNavigation(): boolean {
  const entry = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  return entry?.type === "reload";
}

// Controller hook for the pinned follow-up island: owns fetch + AbortController,
// sessionStorage reload detection, and focus handoff. Contains no JSX.
export function useFollowUp({
  language,
  pinnedProceedingIds,
}: {
  language: Locale;
  pinnedProceedingIds: string[];
}) {
  const [state, dispatch] = useReducer(
    followUpReducer,
    undefined,
    initialFollowUpState,
  );
  const switchHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const latestTurnHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const previousTurnCountRef = useRef(0);
  const pinnedIdsRef = useRef(pinnedProceedingIds);
  pinnedIdsRef.current = pinnedProceedingIds;

  const submitting =
    state.activity.status === "submitting" ? state.activity : null;

  useEffect(() => {
    try {
      const key = threadStorageKey();
      const hadTurns = window.sessionStorage.getItem(key) === "1";
      window.sessionStorage.removeItem(key);
      if (hadTurns && isReloadNavigation()) {
        dispatch({ type: "reloadCleared" });
      }
    } catch {
      // Restricted storage: the upfront scope note still explains volatility.
    }
  }, []);

  useEffect(() => {
    if (!state.turns.length) return;
    try {
      window.sessionStorage.setItem(threadStorageKey(), "1");
    } catch {
      // Ignore storage write failures.
    }
  }, [state.turns.length]);

  useEffect(() => {
    if (!submitting) return;
    const controller = new AbortController();
    const { requestId, question, declinedCandidate } = submitting;

    void (async () => {
      try {
        const response = await fetch("/api/ask/follow-up", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            question,
            language,
            proceedingApiIds: pinnedIdsRef.current,
            ...(declinedCandidate ? { forcePinned: true } : {}),
          }),
          signal: controller.signal,
        });
        const payload = (await response
          .json()
          .catch(() => null)) as FollowUpApiResponse | null;
        if (controller.signal.aborted) return;

        if (!response.ok || !payload || "error" in payload) {
          dispatch({
            type: "requestFailed",
            requestId,
            error: toFollowUpErrorCode(
              payload && "error" in payload ? payload.error?.code : undefined,
            ),
          });
          return;
        }
        if (payload.kind === "switch") {
          dispatch({
            type: "requestPromptedSwitch",
            requestId,
            candidate: payload.candidate,
          });
          return;
        }
        dispatch({
          type: "requestAnswered",
          requestId,
          answer: payload.answer,
        });
      } catch (cause) {
        if (
          controller.signal.aborted ||
          (cause instanceof DOMException && cause.name === "AbortError")
        )
          return;
        dispatch({ type: "requestFailed", requestId, error: "network" });
      }
    })();

    return () => controller.abort();
  }, [submitting, language]);

  useEffect(() => {
    if (state.activity.status === "switch_prompted") {
      switchHeadingRef.current?.focus();
    }
  }, [state.activity.status]);

  useEffect(() => {
    if (state.turns.length > previousTurnCountRef.current) {
      latestTurnHeadingRef.current?.focus();
    }
    previousTurnCountRef.current = state.turns.length;
  }, [state.turns.length]);

  return {
    state,
    switchHeadingRef,
    latestTurnHeadingRef,
    onDraftChange: (value: string) => dispatch({ type: "draftChanged", value }),
    onSubmit: () => dispatch({ type: "submitRequested" }),
    onRetry: () => dispatch({ type: "retryRequested" }),
    onDeclineSwitch: () => dispatch({ type: "switchDeclined" }),
    onDismissReloadNotice: () => dispatch({ type: "dismissReloadNotice" }),
  };
}
