import type { ErrorCode } from "../../../src/i18n/types";
import type { ReaderRateLimitReason } from "../../../src/reader/access-policy";
import type { PageBotVerificationState } from "../../../src/reader/bot-verification";

export type SelectResponse =
  | { kind: "resolved"; proceedingApiIds: string[] }
  | { error: { code: string; reason?: string; message: string } };

// Codes the select route can return; anything else is treated as a search failure.
const serverErrorCodes = new Set<ErrorCode>([
  "no_match",
  "invalid_request",
  "forbidden",
  "unauthorized",
  "verification_required",
  "verification_failed",
  "verification_unavailable",
  "rate_limited",
  "service_paused",
  "proceeding_missing",
  "search_failed",
]);

export function toErrorCode(value: string | undefined): ErrorCode {
  return value && serverErrorCodes.has(value as ErrorCode)
    ? (value as ErrorCode)
    : "search_failed";
}

type LandingWidgetState =
  | { status: "not_required" }
  | { status: "verified" }
  | { status: "pending" }
  | { status: "interactive" }
  | { status: "ready"; token: string }
  | { status: "needs_reset" }
  | { status: "failed" }
  | { status: "unavailable" };

type LandingActivity =
  | {
      status: "idle";
      error: ErrorCode | null;
      rateLimitReason?: ReaderRateLimitReason;
    }
  | { status: "verifying"; interactive?: boolean }
  | {
      status: "searching";
      requestId: number;
      query: string;
      turnstileToken?: string;
    }
  | { status: "navigating" };

export type LandingState = {
  question: string;
  activity: LandingActivity;
  widget: LandingWidgetState;
  nextRequestId: number;
  widgetResetNonce: number;
};

type LandingAction =
  | { type: "questionChanged"; value: string }
  | { type: "draftRestored"; value: string }
  | { type: "submitRequested"; forceWidgetReset?: boolean }
  | { type: "widgetTokenReceived"; token: string }
  | { type: "widgetInteractive" }
  | { type: "widgetExpired" }
  | { type: "widgetErrored"; kind: "failed" | "unavailable" }
  | { type: "widgetRemounted" }
  | { type: "verificationTimedOut" }
  | { type: "searchSucceeded"; requestId: number }
  | {
      type: "searchFailed";
      requestId: number;
      error: ErrorCode;
      rateLimitReason?: ReaderRateLimitReason;
    };

function initialWidgetState(
  verification: PageBotVerificationState,
): LandingWidgetState {
  switch (verification.status) {
    case "required":
      return { status: "pending" };
    case "verified":
      return { status: "verified" };
    case "unavailable":
      return { status: "unavailable" };
    case "not_required":
      return { status: "not_required" };
  }
}

export function initialLandingState(
  question = "",
  verification: PageBotVerificationState = { status: "not_required" },
): LandingState {
  return {
    question,
    activity: { status: "idle", error: null },
    widget: initialWidgetState(verification),
    nextRequestId: 1,
    widgetResetNonce: 0,
  };
}

function reduceSubmit(
  state: LandingState,
  forceWidgetReset: boolean,
): LandingState {
  if (state.activity.status !== "idle") return state;
  const query = state.question.trim();
  if (!query) {
    return { ...state, activity: { status: "idle", error: "empty" } };
  }

  switch (state.widget.status) {
    case "not_required":
    case "verified":
      return {
        ...state,
        activity: {
          status: "searching",
          requestId: state.nextRequestId,
          query,
        },
        nextRequestId: state.nextRequestId + 1,
      };

    case "ready":
      if (!forceWidgetReset) {
        return {
          ...state,
          activity: {
            status: "searching",
            requestId: state.nextRequestId,
            query,
            turnstileToken: state.widget.token,
          },
          widget: { status: "needs_reset" },
          nextRequestId: state.nextRequestId + 1,
        };
      }
      return {
        ...state,
        activity: { status: "verifying" },
        widget: { status: "pending" },
        widgetResetNonce: state.widgetResetNonce + 1,
      };

    case "unavailable":
      if (!forceWidgetReset) {
        return {
          ...state,
          activity: { status: "idle", error: "verification_unavailable" },
        };
      }
      return {
        ...state,
        activity: { status: "verifying" },
        widget: { status: "pending" },
        widgetResetNonce: state.widgetResetNonce + 1,
      };

    case "interactive":
      if (!forceWidgetReset) {
        return {
          ...state,
          activity: { status: "verifying", interactive: true },
        };
      }
      return {
        ...state,
        activity: { status: "verifying" },
        widget: { status: "pending" },
        widgetResetNonce: state.widgetResetNonce + 1,
      };

    case "pending":
      return {
        ...state,
        activity: { status: "verifying" },
        ...(forceWidgetReset
          ? { widgetResetNonce: state.widgetResetNonce + 1 }
          : {}),
      };

    case "needs_reset":
    case "failed":
      return {
        ...state,
        activity: { status: "verifying" },
        widget: { status: "pending" },
        widgetResetNonce: state.widgetResetNonce + 1,
      };
  }
}

export function landingReducer(
  state: LandingState,
  action: LandingAction,
): LandingState {
  switch (action.type) {
    case "questionChanged":
      return {
        ...state,
        question: action.value,
        activity: { status: "idle", error: null },
      };

    case "draftRestored":
      if (state.activity.status !== "idle" || state.question.length > 0) {
        return state;
      }
      return {
        ...state,
        question: action.value,
        activity: { status: "idle", error: null },
      };

    case "submitRequested":
      return reduceSubmit(state, Boolean(action.forceWidgetReset));

    case "widgetTokenReceived":
      if (state.activity.status === "verifying") {
        return {
          ...state,
          activity: {
            status: "searching",
            requestId: state.nextRequestId,
            query: state.question.trim(),
            turnstileToken: action.token,
          },
          widget: { status: "needs_reset" },
          nextRequestId: state.nextRequestId + 1,
        };
      }
      return {
        ...state,
        widget: { status: "ready", token: action.token },
      };

    case "widgetInteractive":
      return {
        ...state,
        widget: { status: "interactive" },
        activity:
          state.activity.status === "verifying"
            ? { status: "verifying", interactive: true }
            : state.activity,
      };

    case "widgetExpired":
      return {
        ...state,
        widget: { status: "needs_reset" },
        activity:
          state.activity.status === "verifying"
            ? { status: "idle", error: "verification_expired" }
            : state.activity,
      };

    case "widgetErrored":
      return {
        ...state,
        widget: { status: action.kind },
        activity:
          state.activity.status === "verifying"
            ? {
                status: "idle",
                error:
                  action.kind === "unavailable"
                    ? "verification_unavailable"
                    : "verification_failed",
              }
            : state.activity,
      };

    case "widgetRemounted":
      if (
        state.widget.status === "not_required" ||
        state.widget.status === "verified"
      ) {
        return state;
      }
      return {
        ...state,
        widget: { status: "pending" },
        activity:
          state.activity.status === "verifying" && state.activity.interactive
            ? { status: "verifying" }
            : state.activity,
      };

    case "verificationTimedOut":
      if (state.activity.status !== "verifying" || state.activity.interactive) {
        return state;
      }
      return {
        ...state,
        activity: { status: "idle", error: "verification_required" },
      };

    case "searchSucceeded":
      if (
        state.activity.status !== "searching" ||
        state.activity.requestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        activity: { status: "navigating" },
        widget:
          state.widget.status === "not_required"
            ? state.widget
            : { status: "verified" },
      };

    case "searchFailed": {
      if (
        state.activity.status !== "searching" ||
        state.activity.requestId !== action.requestId
      ) {
        return state;
      }
      const nextWidget: LandingWidgetState =
        (action.error === "verification_required" ||
          action.error === "verification_failed") &&
        state.widget.status !== "not_required"
          ? state.widget.status === "verified"
            ? { status: "pending" }
            : { status: "needs_reset" }
          : state.widget;
      return {
        ...state,
        activity: {
          status: "idle",
          error: action.error,
          ...(action.error === "rate_limited"
            ? { rateLimitReason: action.rateLimitReason ?? "capacity" }
            : {}),
        },
        widget: nextWidget,
      };
    }
  }
}

export const isVerifying = (state: LandingState) =>
  state.activity.status === "verifying";

export const isSearching = (state: LandingState) =>
  state.activity.status === "searching";

export const isNavigating = (state: LandingState) =>
  state.activity.status === "navigating";

export const isBusy = (state: LandingState) =>
  state.activity.status === "verifying" ||
  state.activity.status === "searching" ||
  state.activity.status === "navigating";

export const currentError = (state: LandingState) =>
  state.activity.status === "idle" ? state.activity.error : null;

export const canSearch = (state: LandingState) =>
  state.activity.status === "idle" && state.question.trim().length > 0;
