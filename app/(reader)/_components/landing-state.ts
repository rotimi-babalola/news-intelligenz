import type { ErrorCode } from "../../../src/i18n/types";
import type { ReaderRateLimitReason } from "../../../src/reader/access-policy";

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

export type LandingState =
  | {
      status: "idle";
      question: string;
      error: ErrorCode | null;
      rateLimitReason?: ReaderRateLimitReason;
    }
  | { status: "verifying"; question: string; interactive?: boolean }
  | { status: "searching"; question: string }
  | { status: "navigating"; question: string };

type LandingAction =
  | { type: "questionChanged"; value: string }
  | { type: "draftRestored"; value: string }
  | { type: "submitEmpty" }
  | { type: "verificationStarted"; interactive?: boolean }
  | { type: "verificationInteractive" }
  | { type: "verificationSucceeded" }
  | {
      type: "verificationFailed";
      error: ErrorCode;
      rateLimitReason?: ReaderRateLimitReason;
    }
  | { type: "searchStarted" }
  | { type: "searchSucceeded" }
  | {
      type: "searchFailed";
      error: ErrorCode;
      rateLimitReason?: ReaderRateLimitReason;
    };

export function initialLandingState(question = ""): LandingState {
  return { status: "idle", question, error: null };
}

export function landingReducer(
  state: LandingState,
  action: LandingAction,
): LandingState {
  switch (action.type) {
    case "questionChanged":
      return { status: "idle", question: action.value, error: null };

    case "draftRestored":
      if (state.status !== "idle" || state.question.length > 0) return state;
      return { status: "idle", question: action.value, error: null };

    case "submitEmpty":
      if (state.status !== "idle") return state;
      return { ...state, error: "empty" };

    case "verificationStarted":
      if (state.status !== "idle") return state;
      if (!state.question.trim()) return { ...state, error: "empty" };
      return {
        status: "verifying",
        question: state.question,
        ...(action.interactive ? { interactive: true } : {}),
      };

    case "verificationInteractive":
      if (state.status !== "verifying") return state;
      return {
        status: "verifying",
        question: state.question,
        interactive: true,
      };

    case "verificationSucceeded":
      if (state.status !== "verifying") return state;
      return { status: "searching", question: state.question };

    case "verificationFailed":
      if (state.status !== "verifying" && state.status !== "idle") return state;
      return {
        status: "idle",
        question: state.question,
        error: action.error,
        ...(action.error === "rate_limited"
          ? { rateLimitReason: action.rateLimitReason ?? "capacity" }
          : {}),
      };

    case "searchStarted":
      if (state.status !== "idle") return state;
      if (!state.question.trim()) return { ...state, error: "empty" };
      return { status: "searching", question: state.question };

    case "searchSucceeded":
      if (state.status !== "searching") return state;
      return { status: "navigating", question: state.question };

    case "searchFailed":
      if (state.status !== "searching") return state;
      return {
        status: "idle",
        question: state.question,
        error: action.error,
        ...(action.error === "rate_limited"
          ? { rateLimitReason: action.rateLimitReason ?? "capacity" }
          : {}),
      };
  }
}

export const isVerifying = (state: LandingState) =>
  state.status === "verifying";

export const isSearching = (state: LandingState) =>
  state.status === "searching";

export const isNavigating = (state: LandingState) =>
  state.status === "navigating";

export const isBusy = (state: LandingState) =>
  state.status === "verifying" ||
  state.status === "searching" ||
  state.status === "navigating";

export const currentError = (state: LandingState) =>
  state.status === "idle" ? state.error : null;

export const canSearch = (state: LandingState) =>
  state.status === "idle" && state.question.trim().length > 0;
