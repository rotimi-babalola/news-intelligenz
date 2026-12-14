export type AccessErrorCode =
  "empty" | "invalid" | "rate_limited" | "service_paused" | "unavailable";

export type AccessState =
  | { status: "idle"; code: string; error: AccessErrorCode | null }
  | { status: "submitting"; code: string }
  | { status: "signing_out"; code: string };

type AccessAction =
  | { type: "codeChanged"; value: string }
  | { type: "submitStarted" }
  | { type: "submitFailed"; error: AccessErrorCode }
  | { type: "signOutStarted" }
  | { type: "signOutFailed"; error: AccessErrorCode };

export function parseInitialAccessError(
  value: string | undefined,
): AccessErrorCode | null {
  if (
    value === "invalid" ||
    value === "rate_limited" ||
    value === "unavailable"
  ) {
    return value;
  }
  return null;
}

export function toAccessErrorCode(code: string | undefined): AccessErrorCode {
  if (code === "invalid_invite") return "invalid";
  if (code === "rate_limited") return "rate_limited";
  if (code === "service_paused") return "service_paused";
  return "unavailable";
}

export function initialAccessState(
  initialError: AccessErrorCode | null,
): AccessState {
  return { status: "idle", code: "", error: initialError };
}

export function accessReducer(
  state: AccessState,
  action: AccessAction,
): AccessState {
  switch (action.type) {
    case "codeChanged":
      if (state.status !== "idle") return state;
      return { status: "idle", code: action.value, error: null };

    case "submitStarted":
      if (state.status !== "idle") return state;
      if (!state.code.trim()) {
        return { status: "idle", code: state.code, error: "empty" };
      }
      return { status: "submitting", code: state.code };

    case "submitFailed":
      if (state.status !== "submitting") return state;
      return { status: "idle", code: state.code, error: action.error };

    case "signOutStarted":
      if (state.status !== "idle") return state;
      return { status: "signing_out", code: state.code };

    case "signOutFailed":
      if (state.status !== "signing_out") return state;
      return { status: "idle", code: state.code, error: action.error };
  }
}
