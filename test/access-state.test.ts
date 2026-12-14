import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessReducer,
  initialAccessState,
  parseInitialAccessError,
  toAccessErrorCode,
} from "../app/(reader)/access/access-state.js";

test("access state starts idle with optional initial server error and clears on edit", () => {
  const initial = initialAccessState("invalid");
  assert.deepEqual(initial, { status: "idle", code: "", error: "invalid" });

  const edited = accessReducer(initial, {
    type: "codeChanged",
    value: "secret-code",
  });
  assert.deepEqual(edited, {
    status: "idle",
    code: "secret-code",
    error: null,
  });
});

test("access state rejects empty submit and transitions cleanly through submit and failure", () => {
  const empty = accessReducer(initialAccessState(null), {
    type: "submitStarted",
  });
  assert.deepEqual(empty, { status: "idle", code: "", error: "empty" });

  const typed = accessReducer(initialAccessState(null), {
    type: "codeChanged",
    value: "  valid-token  ",
  });
  const submitting = accessReducer(typed, { type: "submitStarted" });
  assert.equal(submitting.status, "submitting");

  const failed = accessReducer(submitting, {
    type: "submitFailed",
    error: "invalid",
  });
  assert.deepEqual(failed, {
    status: "idle",
    code: "  valid-token  ",
    error: "invalid",
  });
});

test("access state supports sign-out lifecycle and maps server error codes safely", () => {
  const signingOut = accessReducer(initialAccessState(null), {
    type: "signOutStarted",
  });
  assert.equal(signingOut.status, "signing_out");

  const failed = accessReducer(signingOut, {
    type: "signOutFailed",
    error: "unavailable",
  });
  assert.deepEqual(failed, {
    status: "idle",
    code: "",
    error: "unavailable",
  });

  assert.equal(parseInitialAccessError("invalid"), "invalid");
  assert.equal(parseInitialAccessError("rate_limited"), "rate_limited");
  assert.equal(parseInitialAccessError("unavailable"), "unavailable");
  assert.equal(parseInitialAccessError("other"), null);
  assert.equal(toAccessErrorCode("invalid_invite"), "invalid");
  assert.equal(toAccessErrorCode("rate_limited"), "rate_limited");
  assert.equal(toAccessErrorCode("service_paused"), "service_paused");
  assert.equal(toAccessErrorCode("unknown"), "unavailable");
});
