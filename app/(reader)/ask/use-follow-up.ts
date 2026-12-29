import { useEffect, useReducer, useRef } from "react";
import type { Locale } from "../../../src/i18n";
import {
  decorateGroupedAnswer,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import { dispatchQuotaUpdate } from "../_components/daily-quota-counter";
import {
  followUpReducer,
  initialFollowUpState,
  parseFollowUpResponse,
  shouldShowReloadNotice,
} from "./follow-up-state";

// Module-level flag resets only on a real document reload, distinguishing a
// true reload from client-side App Router navigations where PerformanceTiming
// still reports the initial document's "reload" entry.
let hasWrittenFollowUpInDocument = false;

function threadStorageKey() {
  return `klarantwort:follow-up:${window.location.pathname}${window.location.search}`;
}

// Controller hook for the pinned follow-up island: owns fetch + AbortController,
// sessionStorage reload detection, and focus handoff. Contains no JSX.
export function useFollowUp({
  language,
  pinnedProceedingIds,
  sourceContext,
}: {
  language: Locale;
  pinnedProceedingIds: string[];
  sourceContext?: SourceLinkContext;
}) {
  const [state, dispatch] = useReducer(
    followUpReducer,
    undefined,
    initialFollowUpState,
  );
  const switchHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const latestTurnHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const previousTurnCountRef = useRef(0);
  const requestIdRef = useRef(0);
  const sourceContextRef = useRef(sourceContext);
  sourceContextRef.current = sourceContext;

  const submitting =
    state.activity.status === "submitting" ? state.activity : null;
  const pinnedKey = pinnedProceedingIds.join(",");

  useEffect(() => {
    try {
      const key = threadStorageKey();
      const hadStoredTurns = window.sessionStorage.getItem(key) === "1";
      window.sessionStorage.removeItem(key);
      const entry = performance.getEntriesByType("navigation")[0] as
        PerformanceNavigationTiming | undefined;
      if (
        shouldShowReloadNotice({
          hadStoredTurns,
          hasWrittenInDocument: hasWrittenFollowUpInDocument,
          navigationType: entry?.type,
          navigationUrl: entry?.name,
          currentUrl: window.location.href,
        })
      ) {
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

  // Single effect drives every in-flight follow-up request from reducer state,
  // so transition guards live only in followUpReducer and cleanup aborts stale
  // requests automatically.
  useEffect(() => {
    if (!submitting) return;
    const { requestId, pending } = submitting;
    const controller = new AbortController();

    async function run() {
      try {
        const response = await fetch("/api/ask/follow-up", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            question: pending.question,
            language,
            proceedingApiIds: pinnedKey ? pinnedKey.split(",") : [],
            ...(pending.forcePinned ? { forcePinned: true } : {}),
          }),
          signal: controller.signal,
        });
        const payload: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;

        const parsed = parseFollowUpResponse(response.ok, payload);
        if (parsed.kind === "error") {
          if (
            parsed.error === "rate_limited" &&
            parsed.rateLimitReason === "personal_daily"
          ) {
            dispatchQuotaUpdate({ remaining: 0 });
          }
          dispatch({
            type: "requestFailed",
            requestId,
            error: parsed.error,
            ...(parsed.rateLimitReason
              ? { rateLimitReason: parsed.rateLimitReason }
              : {}),
          });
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
        if (parsed.personalQuota) {
          dispatchQuotaUpdate(parsed.personalQuota);
        }
        dispatch({
          type: "requestAnswered",
          requestId,
          answer: decorateGroupedAnswer(
            parsed.answer,
            sourceContextRef.current,
          ),
        });
      } catch (cause) {
        if (
          controller.signal.aborted ||
          (cause instanceof DOMException && cause.name === "AbortError")
        )
          return;
        dispatch({ type: "requestFailed", requestId, error: "network" });
      }
    }

    void run();
    return () => controller.abort();
  }, [submitting, language, pinnedKey]);

  const nextRequestId = () => ++requestIdRef.current;

  return {
    state,
    switchHeadingRef,
    latestTurnHeadingRef,
    onDraftChange: (value: string) => dispatch({ type: "draftChanged", value }),
    onSubmit: () =>
      dispatch({ type: "submitRequested", requestId: nextRequestId() }),
    onRetry: () =>
      dispatch({ type: "retryRequested", requestId: nextRequestId() }),
    onRetryTurn: (turnId: number) =>
      dispatch({
        type: "turnRetryRequested",
        requestId: nextRequestId(),
        turnId,
      }),
    onDeclineSwitch: () =>
      dispatch({ type: "switchDeclined", requestId: nextRequestId() }),
    onDismissReloadNotice: () => dispatch({ type: "dismissReloadNotice" }),
  };
}
