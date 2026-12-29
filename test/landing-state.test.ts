import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearLandingDraft,
  readStoredLandingDraft,
  readSyncLandingDraft,
  saveLandingDraft,
  type DraftStorage,
} from "../app/(reader)/_components/landing-draft.js";
import {
  isRetryableRateLimitReason,
  resolveRateLimitReason,
} from "../src/reader/access-policy.js";
import {
  canSearch,
  currentError,
  initialLandingState,
  isBusy,
  isNavigating,
  isSearching,
  isVerifying,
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

function memoryStorage(initial: Record<string, string> = {}): DraftStorage {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

test("initialLandingState accepts a restored draft question in idle status", () => {
  const state = initialLandingState("How do housing plans work?");
  assert.deepEqual(state, {
    status: "idle",
    question: "How do housing plans work?",
    error: null,
  });
  assert.equal(canSearch(state), true);
  assert.equal(isBusy(state), false);
});

test("draftRestored only populates an empty idle input", () => {
  assert.deepEqual(
    landingReducer(initialLandingState(), {
      type: "draftRestored",
      value: "Housing costs?",
    }),
    { status: "idle", question: "Housing costs?", error: null },
  );
  assert.deepEqual(
    landingReducer(typed("Already typing"), {
      type: "draftRestored",
      value: "Housing costs?",
    }),
    { status: "idle", question: "Already typing", error: null },
  );
  assert.equal(
    landingReducer(searching(), {
      type: "draftRestored",
      value: "Other",
    }).status,
    "searching",
  );
});

test("landing draft saves synchronously and restores via memory or session storage until cleared", () => {
  const storage = memoryStorage();
  clearLandingDraft(storage);
  assert.equal(readSyncLandingDraft(), "");
  assert.equal(readStoredLandingDraft(storage), "");

  saveLandingDraft("Which plans aim to lower housing costs?", storage);
  assert.equal(
    readSyncLandingDraft(),
    "Which plans aim to lower housing costs?",
  );
  assert.equal(
    readStoredLandingDraft(storage),
    "Which plans aim to lower housing costs?",
  );

  // Clearing memory only simulates a document reload on /ask before pressing Back.
  clearLandingDraft(null);
  assert.equal(readSyncLandingDraft(), "");
  assert.equal(
    readStoredLandingDraft(storage),
    "Which plans aim to lower housing costs?",
  );

  clearLandingDraft(storage);
  assert.equal(readSyncLandingDraft(), "");
  assert.equal(readStoredLandingDraft(storage), "");
});

test("landing draft helpers degrade safely when storage access throws", () => {
  const blocked: DraftStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  clearLandingDraft(blocked);
  saveLandingDraft("Grid charges?", blocked);
  assert.equal(readSyncLandingDraft(), "Grid charges?");
  clearLandingDraft(null);
  assert.equal(readStoredLandingDraft(blocked), "");
});

test("landing maps unauthorized, rate_limited, and service_paused API errors to typed states", () => {
  for (const code of ["unauthorized", "service_paused"] as const) {
    assert.equal(toErrorCode(code), code);
    const failed = landingReducer(searching(), {
      type: "searchFailed",
      error: code,
    });
    assert.deepEqual(failed, {
      status: "idle",
      question: "Wohnungen",
      error: code,
    });
  }

  assert.equal(toErrorCode("rate_limited"), "rate_limited");
  assert.equal(resolveRateLimitReason("burst"), "burst");
  assert.equal(resolveRateLimitReason("concurrency"), "concurrency");
  assert.equal(resolveRateLimitReason("personal_daily"), "personal_daily");
  assert.equal(resolveRateLimitReason("capacity"), "capacity");
  assert.equal(resolveRateLimitReason("unknown"), "capacity");
  assert.equal(resolveRateLimitReason(undefined), "capacity");

  assert.equal(isRetryableRateLimitReason("burst"), true);
  assert.equal(isRetryableRateLimitReason("concurrency"), true);
  assert.equal(isRetryableRateLimitReason("personal_daily"), false);
  assert.equal(isRetryableRateLimitReason("capacity"), false);

  for (const reason of [
    "burst",
    "concurrency",
    "personal_daily",
    "capacity",
  ] as const) {
    const failed = landingReducer(searching("Wohnungen"), {
      type: "searchFailed",
      error: "rate_limited",
      rateLimitReason: reason,
    });
    assert.deepEqual(failed, {
      status: "idle",
      question: "Wohnungen",
      error: "rate_limited",
      rateLimitReason: reason,
    });
  }
});

test("verification lifecycle transitions cleanly, preserves typed question on error, and maps verification error codes", () => {
  for (const code of [
    "verification_required",
    "verification_failed",
    "verification_unavailable",
  ] as const) {
    assert.equal(toErrorCode(code), code);
  }

  // Empty submit during verificationStart stays idle with empty error.
  assert.deepEqual(
    landingReducer(initialLandingState("   "), {
      type: "verificationStarted",
    }),
    { status: "idle", question: "   ", error: "empty" },
  );

  const verifying = landingReducer(typed("Wohnungen"), {
    type: "verificationStarted",
  });
  assert.deepEqual(verifying, { status: "verifying", question: "Wohnungen" });
  assert.equal(isVerifying(verifying), true);
  assert.equal(isSearching(verifying), false);
  assert.equal(isNavigating(verifying), false);
  assert.equal(isBusy(verifying), true);
  assert.equal(canSearch(verifying), false);
  assert.equal(currentError(verifying), null);

  // Success transitions directly to searching so /api/select runs seamlessly.
  const startedSearch = landingReducer(verifying, {
    type: "verificationSucceeded",
  });
  assert.deepEqual(startedSearch, {
    status: "searching",
    question: "Wohnungen",
  });
  assert.deepEqual(
    landingReducer(initialLandingState("Wohnungen"), {
      type: "verificationSucceeded",
    }),
    initialLandingState("Wohnungen"),
  );

  // Typing while verifying cancels back to idle with updated question.
  assert.deepEqual(
    landingReducer(verifying, {
      type: "questionChanged",
      value: "Mietpreisbremse",
    }),
    { status: "idle", question: "Mietpreisbremse", error: null },
  );

  // Failure from verifying or idle preserves question and records error (and rateLimitReason).
  assert.deepEqual(
    landingReducer(verifying, {
      type: "verificationFailed",
      error: "verification_failed",
    }),
    {
      status: "idle",
      question: "Wohnungen",
      error: "verification_failed",
    },
  );
  assert.deepEqual(
    landingReducer(typed("Wohnungen"), {
      type: "verificationFailed",
      error: "verification_expired",
    }),
    {
      status: "idle",
      question: "Wohnungen",
      error: "verification_expired",
    },
  );
  assert.deepEqual(
    landingReducer(verifying, {
      type: "verificationFailed",
      error: "rate_limited",
      rateLimitReason: "burst",
    }),
    {
      status: "idle",
      question: "Wohnungen",
      error: "rate_limited",
      rateLimitReason: "burst",
    },
  );

  // Failures are ignored while searching or navigating.
  const searchingState = searching("Wohnungen");
  assert.deepEqual(
    landingReducer(searchingState, {
      type: "verificationFailed",
      error: "verification_failed",
    }),
    searchingState,
  );
  const navigatingState = landingReducer(searchingState, {
    type: "searchSucceeded",
  });
  assert.deepEqual(
    landingReducer(navigatingState, {
      type: "verificationFailed",
      error: "verification_failed",
    }),
    navigatingState,
  );

  // Interactive verification transitions cleanly from verifying or idle and is ignored elsewhere.
  const startedInteractive = landingReducer(typed("Wohnungen"), {
    type: "verificationStarted",
    interactive: true,
  });
  assert.deepEqual(startedInteractive, {
    status: "verifying",
    question: "Wohnungen",
    interactive: true,
  });
  assert.deepEqual(
    landingReducer(verifying, { type: "verificationInteractive" }),
    {
      status: "verifying",
      question: "Wohnungen",
      interactive: true,
    },
  );
  assert.deepEqual(
    landingReducer(typed("Wohnungen"), { type: "verificationInteractive" }),
    typed("Wohnungen"),
  );
  assert.deepEqual(
    landingReducer(searchingState, { type: "verificationInteractive" }),
    searchingState,
  );
  assert.deepEqual(
    landingReducer(startedInteractive, { type: "verificationSucceeded" }),
    {
      status: "searching",
      question: "Wohnungen",
    },
  );
});
