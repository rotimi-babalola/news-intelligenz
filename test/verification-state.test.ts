import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initialVerificationState,
  toVerificationErrorCode,
  verificationReducer,
} from "../app/(reader)/ask/verification-state.js";

test("verification interstitial starts checking and transitions cleanly through verifying, error, and retry", () => {
  const initial = initialVerificationState();
  assert.deepEqual(initial, { status: "checking" });

  const verifying = verificationReducer(initial, { type: "tokenSubmitted" });
  assert.deepEqual(verifying, { status: "verifying" });

  // Submitting again while already verifying is ignored.
  assert.deepEqual(
    verificationReducer(verifying, { type: "tokenSubmitted" }),
    verifying,
  );

  // Failures from checking or verifying enter error with the typed code.
  const failedFromChecking = verificationReducer(initial, {
    type: "failed",
    error: "verification_expired",
  });
  assert.deepEqual(failedFromChecking, {
    status: "error",
    error: "verification_expired",
  });

  const failedFromVerifying = verificationReducer(verifying, {
    type: "failed",
    error: "verification_failed",
  });
  assert.deepEqual(failedFromVerifying, {
    status: "error",
    error: "verification_failed",
  });

  // Retry returns from error to checking and is ignored in other states.
  assert.deepEqual(
    verificationReducer(failedFromVerifying, { type: "retryRequested" }),
    { status: "checking" },
  );
  assert.deepEqual(
    verificationReducer(verifying, { type: "retryRequested" }),
    verifying,
  );
});

test("toVerificationErrorCode preserves known verification codes and falls back safely", () => {
  for (const code of [
    "verification_required",
    "verification_failed",
    "verification_expired",
    "verification_unavailable",
    "rate_limited",
    "service_paused",
    "network",
  ] as const) {
    assert.equal(toVerificationErrorCode(code), code);
  }
  assert.equal(toVerificationErrorCode("unknown"), "verification_failed");
  assert.equal(toVerificationErrorCode(undefined), "verification_failed");
});
