import { useEffect, useReducer, useRef } from "react";
import type { Locale } from "../../../src/i18n";
import {
  followUpReducer,
  initialFollowUpState,
  parseFollowUpResponse,
  type PendingFollowUp,
} from "./follow-up-state";

// Module-level flag resets only on a real document reload, distinguishing a
// true reload from client-side App Router navigations where PerformanceTiming
// still reports the initial document's "reload" entry.
let hasWrittenFollowUpInDocument = false;

function threadStorageKey() {
  return `klarantwort:follow-up:${window.location.pathname}${window.location.search}`;
}

function isInitialReloadOfCurrentUrl(): boolean {
  if (hasWrittenFollowUpInDocument) return false;
  const entry = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  return entry?.type === "reload" && entry.name === window.location.href;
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
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    try {
      const key = threadStorageKey();
      const hadTurns = window.sessionStorage.getItem(key) === "1";
      window.sessionStorage.removeItem(key);
      if (hadTurns && isInitialReloadOfCurrentUrl()) {
        dispatch({ type: "reloadCleared" });
      }
    } catch {
      // Restricted storage: the upfront scope note still explains volatility.
    }
  }, []);

  useEffect(() => {
    if (!state.turns.length) return;
    hasWrittenFollowUpInDocument = true;
    try {
      window.sessionStorage.setItem(threadStorageKey(), "1");
    } catch {
      // Ignore storage write failures.
    }
  }, [state.turns.length]);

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

  async function sendFollowUp(requestId: number, pending: PendingFollowUp) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/ask/follow-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: pending.question,
          language,
          proceedingApiIds: pinnedProceedingIds,
          ...(pending.declinedCandidate ? { forcePinned: true } : {}),
        }),
        signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;

      const parsed = parseFollowUpResponse(response.ok, payload);
      if (parsed.kind === "error") {
        dispatch({ type: "requestFailed", requestId, error: parsed.error });
        return;
      }
      if (parsed.kind === "switch") {
        dispatch({
          type: "requestPromptedSwitch",
          requestId,
          candidate: parsed.candidate,
        });
        return;
      }
      dispatch({
        type: "requestAnswered",
        requestId,
        answer: parsed.answer,
      });
    } catch (cause) {
      if (
        controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError")
      )
        return;
      dispatch({ type: "requestFailed", requestId, error: "network" });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function onSubmit() {
    if (state.activity.status === "submitting") return;
    const requestId = ++requestIdRef.current;
    const question = state.draft.trim();
    dispatch({ type: "submitRequested", requestId });
    if (question) void sendFollowUp(requestId, { question });
  }

  function onRetry() {
    if (state.activity.status !== "idle" || !state.activity.failed) return;
    const requestId = ++requestIdRef.current;
    const { failed } = state.activity;
    dispatch({ type: "retryRequested", requestId });
    void sendFollowUp(requestId, failed);
  }

  function onRetryTurn(turnId: number) {
    if (state.activity.status === "submitting") return;
    const turn = state.turns.find((item) => item.id === turnId);
    if (!turn) return;
    const requestId = ++requestIdRef.current;
    dispatch({ type: "turnRetryRequested", requestId, turnId });
    void sendFollowUp(requestId, {
      question: turn.question,
      replaceTurnId: turn.id,
      ...(turn.declinedCandidate
        ? { declinedCandidate: turn.declinedCandidate }
        : {}),
    });
  }

  function onDeclineSwitch() {
    if (state.activity.status !== "switch_prompted") return;
    const requestId = ++requestIdRef.current;
    const pending: PendingFollowUp = {
      question: state.activity.question,
      declinedCandidate: state.activity.candidate,
    };
    dispatch({ type: "switchDeclined", requestId });
    void sendFollowUp(requestId, pending);
  }

  return {
    state,
    switchHeadingRef,
    latestTurnHeadingRef,
    onDraftChange: (value: string) => dispatch({ type: "draftChanged", value }),
    onSubmit,
    onRetry,
    onRetryTurn,
    onDeclineSwitch,
    onDismissReloadNotice: () => dispatch({ type: "dismissReloadNotice" }),
  };
}
