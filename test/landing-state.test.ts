import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canSearch,
  currentError,
  initialLandingState,
  isBusy,
  isNavigating,
  isSearching,
  landingReducer,
  toErrorCode,
  type LandingState,
} from "../app/(reader)/_components/landing-state.js";

const typed = (question = "Wohnungen"): LandingState =>
  landingReducer(initialLandingState(), {
    type: "questionChanged",
    value: question,
  });

const searching = (question = "Wohnungen"): LandingState =>
  landingReducer(typed(question), { type: "searchStarted" });

test("the landing starts idle", () => {
  const state = initialLandingState();
  assert.deepEqual(state, { status: "idle", question: "", error: null });
  assert.equal(isSearching(state), false);
  assert.equal(isNavigating(state), false);
  assert.equal(isBusy(state), false);
  assert.equal(canSearch(state), false);
  assert.equal(currentError(state), null);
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

test("submitting empty only adds the empty error while idle", () => {
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "submitEmpty" }),
    { status: "idle", question: "", error: "empty" },
  );
  assert.equal(
    landingReducer(searching(), { type: "submitEmpty" }).status,
    "searching",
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
});

test("search outcomes are applied only while searching", () => {
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "searchSucceeded" }),
    initialLandingState(),
  );
  assert.deepEqual(
    landingReducer(initialLandingState(), {
      type: "searchFailed",
      error: "network",
    }),
    initialLandingState(),
  );
});

test("a resolved search enters navigating so submission stays disabled until /ask takes over", () => {
  const state = landingReducer(searching(), { type: "searchSucceeded" });
  assert.deepEqual(state, {
    status: "navigating",
    question: "Wohnungen",
  });
  assert.equal(isSearching(state), false);
  assert.equal(isNavigating(state), true);
  assert.equal(isBusy(state), true);
  assert.equal(canSearch(state), false);
  assert.equal(currentError(state), null);
});

test("typing while navigating returns cleanly to idle with the updated question", () => {
  const navigating = landingReducer(searching(), { type: "searchSucceeded" });
  const edited = landingReducer(navigating, {
    type: "questionChanged",
    value: "Wohnungen in Berlin",
  });
  assert.deepEqual(edited, {
    status: "idle",
    question: "Wohnungen in Berlin",
    error: null,
  });
  assert.equal(isBusy(edited), false);
  assert.equal(canSearch(edited), true);
});

test("empty submit and search failures are ignored while navigating", () => {
  const navigating = landingReducer(searching(), { type: "searchSucceeded" });
  assert.deepEqual(
    landingReducer(navigating, { type: "submitEmpty" }),
    navigating,
  );
  assert.deepEqual(
    landingReducer(navigating, { type: "searchStarted" }),
    navigating,
  );
  assert.deepEqual(
    landingReducer(navigating, { type: "searchFailed", error: "network" }),
    navigating,
  );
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
