import type { ErrorCode } from "../../../src/i18n/types";

export type Candidate = {
  apiId: string;
  title: string | null;
  type: string | null;
  deliberationState: string | null;
  lastActivity: string | null;
};

export type SelectResponse =
  | { kind: "selected"; proceeding: Candidate }
  | { kind: "candidates"; candidates: Candidate[] }
  | { error: { code: string; message: string } };

// Codes the select route can return; anything else is treated as a search failure.
const serverErrorCodes = new Set<ErrorCode>([
  "no_match",
  "invalid_request",
  "forbidden",
  "proceeding_missing",
  "search_failed",
]);

export function toErrorCode(value: string | undefined): ErrorCode {
  return value && serverErrorCodes.has(value as ErrorCode)
    ? (value as ErrorCode)
    : "search_failed";
}

export type LandingState =
  | { status: "idle"; question: string; error: ErrorCode | null }
  | { status: "searching"; question: string }
  | { status: "picker"; question: string; candidates: Candidate[] };

export type LandingAction =
  | { type: "questionChanged"; value: string }
  | { type: "submitEmpty" }
  | { type: "searchStarted" }
  | { type: "searchSucceeded"; candidates: Candidate[] }
  | { type: "searchSelected" }
  | { type: "searchFailed"; error: ErrorCode }
  | { type: "pickerDismissed" };

export function initialLandingState(): LandingState {
  return { status: "idle", question: "", error: null };
}

export function landingReducer(
  state: LandingState,
  action: LandingAction,
): LandingState {
  switch (action.type) {
    case "questionChanged":
      // The picker is modal: the main field cannot change underneath it.
      if (state.status === "picker") return state;
      return { status: "idle", question: action.value, error: null };

    case "submitEmpty":
      if (state.status !== "idle") return state;
      return { ...state, error: "empty" };

    case "searchStarted":
      if (state.status !== "idle") return state;
      if (!state.question.trim()) return { ...state, error: "empty" };
      return { status: "searching", question: state.question };

    case "searchSucceeded":
      if (state.status !== "searching") return state;
      return {
        status: "picker",
        question: state.question,
        candidates: action.candidates,
      };

    case "searchSelected":
      if (state.status !== "searching") return state;
      return { status: "idle", question: state.question, error: null };

    case "searchFailed":
      if (state.status !== "searching") return state;
      return { status: "idle", question: state.question, error: action.error };

    case "pickerDismissed":
      if (state.status !== "picker") return state;
      return { status: "idle", question: state.question, error: null };
  }
}

export const isSearching = (state: LandingState) =>
  state.status === "searching";

export const isPickerOpen = (state: LandingState) => state.status === "picker";

export const pickerCandidates = (state: LandingState) =>
  state.status === "picker" ? state.candidates : null;

export const currentError = (state: LandingState) =>
  state.status === "idle" ? state.error : null;

export const canSearch = (state: LandingState) =>
  state.status === "idle" && state.question.trim().length > 0;
