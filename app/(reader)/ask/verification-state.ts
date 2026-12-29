import {
  VERIFICATION_ERROR_CODES,
  type VerificationErrorCode,
} from "../../../src/i18n/types";

const KNOWN_ERROR_CODES = new Set<string>(VERIFICATION_ERROR_CODES);

export function toVerificationErrorCode(
  value: string | undefined,
): VerificationErrorCode {
  return value && KNOWN_ERROR_CODES.has(value)
    ? (value as VerificationErrorCode)
    : "verification_failed";
}

export type VerificationState =
  | { status: "checking" }
  | { status: "verifying" }
  | { status: "error"; error: VerificationErrorCode };

type VerificationAction =
  | { type: "tokenSubmitted" }
  | { type: "failed"; error: VerificationErrorCode }
  | { type: "retryRequested" };

export function initialVerificationState(): VerificationState {
  return { status: "checking" };
}

export function verificationReducer(
  state: VerificationState,
  action: VerificationAction,
): VerificationState {
  switch (action.type) {
    case "tokenSubmitted":
      if (state.status !== "checking") return state;
      return { status: "verifying" };

    case "failed":
      return { status: "error", error: action.error };

    case "retryRequested":
      if (state.status !== "error") return state;
      return { status: "checking" };
  }
}
