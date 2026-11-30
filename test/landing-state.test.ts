import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canSearch,
  currentError,
  initialLandingState,
  isPickerOpen,
  isSearching,
  landingReducer,
  pickerCandidates,
  toErrorCode,
  type Candidate,
  type LandingState,
} from "../app/(reader)/_components/landing-state.js";

const candidate = (apiId: string): Candidate => ({
  apiId,
  title: `Proceeding ${apiId}`,
  type: "Antrag",
  deliberationState: "Überwiesen",
  lastActivity: "2026-11-05T00:00:00.000Z",
});

const typed = (question = "Wohnungen"): LandingState =>
  landingReducer(initialLandingState(), {
    type: "questionChanged",
    value: question,
  });

const searching = (question = "Wohnungen"): LandingState =>
  landingReducer(typed(question), { type: "searchStarted" });

const picker = (): LandingState =>
  landingReducer(searching(), {
    type: "searchSucceeded",
    candidates: [candidate("1"), candidate("2")],
  });

test("the landing starts idle", () => {
  const state = initialLandingState();
  assert.deepEqual(state, { status: "idle", question: "", error: null });
  assert.equal(isSearching(state), false);
  assert.equal(isPickerOpen(state), false);
  assert.equal(canSearch(state), false);
  assert.equal(currentError(state), null);
  assert.equal(pickerCandidates(state), null);
});

test("typing while idle updates the question and clears the error", () => {
  const errored = landingReducer(initialLandingState(), {
    type: "submitEmpty",
  });
  const state = landingReducer(errored, {
    type: "questionChanged",
    value: "Wohnungen",
  });
  assert.deepEqual(state, {
    status: "idle",
    question: "Wohnungen",
    error: null,
  });
  assert.equal(canSearch(state), true);
});

test("typing while searching abandons the search", () => {
  const state = landingReducer(searching(), {
    type: "questionChanged",
    value: "Wohnungen und Mieten",
  });
  assert.equal(state.status, "idle");
  assert.equal(state.question, "Wohnungen und Mieten");
});

test("typing is ignored while the picker is open", () => {
  assert.deepEqual(
    landingReducer(picker(), { type: "questionChanged", value: "Mieten" }),
    picker(),
  );
});

test("submitting empty only adds the empty error while idle", () => {
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "submitEmpty" }),
    { status: "idle", question: "", error: "empty" },
  );
  assert.equal(
    landingReducer(searching(), { type: "submitEmpty" }).status,
    "searching",
  );
  assert.equal(
    landingReducer(picker(), { type: "submitEmpty" }).status,
    "picker",
  );
});

test("a search starts only from idle with a non-empty question", () => {
  assert.equal(searching().status, "searching");
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "searchStarted" }),
    { ...initialLandingState(), error: "empty" },
  );
  assert.equal(
    landingReducer(typed("   "), { type: "searchStarted" }).status,
    "idle",
  );
  assert.equal(
    landingReducer(searching(), { type: "searchStarted" }).status,
    "searching",
  );
  assert.equal(
    landingReducer(picker(), { type: "searchStarted" }).status,
    "picker",
  );
});

test("search outcomes are applied only while searching", () => {
  const list = [candidate("1")];
  assert.deepEqual(
    landingReducer(initialLandingState(), {
      type: "searchSucceeded",
      candidates: list,
    }),
    initialLandingState(),
  );
  assert.deepEqual(
    landingReducer(picker(), { type: "searchSucceeded", candidates: list }),
    picker(),
  );
  assert.deepEqual(
    landingReducer(initialLandingState(), {
      type: "searchFailed",
      error: "network",
    }),
    initialLandingState(),
  );
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "searchSelected" }),
    initialLandingState(),
  );
});

test("candidate results open the picker and dismissal keeps the question", () => {
  const state = picker();
  assert.equal(state.status, "picker");
  assert.deepEqual(
    pickerCandidates(state)?.map((item) => item.apiId),
    ["1", "2"],
  );

  const closed = landingReducer(state, { type: "pickerDismissed" });
  assert.deepEqual(closed, {
    status: "idle",
    question: "Wohnungen",
    error: null,
  });
  assert.deepEqual(landingReducer(closed, { type: "pickerDismissed" }), closed);
});

test("a selected proceeding returns to idle before navigation", () => {
  assert.deepEqual(landingReducer(searching(), { type: "searchSelected" }), {
    status: "idle",
    question: "Wohnungen",
    error: null,
  });
});

test("a failed search returns to idle with the error code", () => {
  const state = landingReducer(searching(), {
    type: "searchFailed",
    error: "no_match",
  });
  assert.deepEqual(state, {
    status: "idle",
    question: "Wohnungen",
    error: "no_match",
  });
  assert.equal(currentError(state), "no_match");
});

test("select route error codes are typed and unknown codes fall back", () => {
  for (const code of [
    "no_match",
    "invalid_request",
    "forbidden",
    "proceeding_missing",
    "search_failed",
  ])
    assert.equal(toErrorCode(code), code);
  assert.equal(toErrorCode("empty"), "search_failed");
  assert.equal(toErrorCode("network"), "search_failed");
  assert.equal(toErrorCode("surprise"), "search_failed");
  assert.equal(toErrorCode(undefined), "search_failed");
});
