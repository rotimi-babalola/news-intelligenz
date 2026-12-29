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
import {
  isRetryableRateLimitReason,
  resolveRateLimitReason,
} from "../src/reader/access-policy.js";
import type { PageBotVerificationState } from "../src/reader/bot-verification.js";

const REQUIRED_VERIFICATION: PageBotVerificationState = {
  status: "required",
  siteKey: "0x4AAAAAAAtestkey",
  action: "reader_ask",
};

const VERIFIED_VERIFICATION: PageBotVerificationState = {
  status: "verified",
  siteKey: "0x4AAAAAAAtestkey",
  action: "reader_ask",
};

const typed = (
  question = "Wohnungen",
  verification: PageBotVerificationState = { status: "not_required" },
): LandingState =>
  landingReducer(initialLandingState("", verification), {
    type: "questionChanged",
    value: question,
  });

const searching = (
  question = "Wohnungen",
  verification: PageBotVerificationState = { status: "not_required" },
): LandingState =>
  landingReducer(typed(question, verification), { type: "submitRequested" });

const activeRequestId = (state: LandingState): number => {
  assert.equal(state.activity.status, "searching");
  return state.activity.requestId;
};

test("the landing starts idle and maps initial bot verification state", () => {
  const state = initialLandingState();
  assert.deepEqual(state, {
    question: "",
    activity: { status: "idle", error: null },
    widget: { status: "not_required" },
    nextRequestId: 1,
    widgetResetNonce: 0,
  });
  assert.equal(isSearching(state), false);
  assert.equal(isNavigating(state), false);
  assert.equal(isBusy(state), false);
  assert.equal(canSearch(state), false);
  assert.equal(currentError(state), null);

  assert.deepEqual(initialLandingState("", REQUIRED_VERIFICATION).widget, {
    status: "pending",
  });
  assert.deepEqual(initialLandingState("", VERIFIED_VERIFICATION).widget, {
    status: "verified",
  });
  assert.deepEqual(initialLandingState("", { status: "unavailable" }).widget, {
    status: "unavailable",
  });
});

test("typing while idle updates the question and clears the error", () => {
  const errored = landingReducer(initialLandingState(), {
    type: "submitRequested",
  });
  assert.equal(currentError(errored), "empty");

  const state = landingReducer(errored, {
    type: "questionChanged",
    value: "Wohnungen",
  });
  assert.deepEqual(state.activity, { status: "idle", error: null });
  assert.equal(state.question, "Wohnungen");
  assert.equal(canSearch(state), true);
});

test("typing while searching abandons the search and preserves widget state", () => {
  const started = searching();
  const state = landingReducer(started, {
    type: "questionChanged",
    value: "Wohnungen und Mieten",
  });
  assert.equal(state.activity.status, "idle");
  assert.equal(state.question, "Wohnungen und Mieten");
  assert.deepEqual(state.widget, started.widget);
});

test("submitting empty only adds the empty error while idle", () => {
  assert.deepEqual(
    landingReducer(initialLandingState(), { type: "submitRequested" }).activity,
    { status: "idle", error: "empty" },
  );
  assert.equal(
    landingReducer(searching(), { type: "submitRequested" }).activity.status,
    "searching",
  );
});

test("a search starts only from idle with a non-empty trimmed question", () => {
  const started = searching("  Wohnungen  ");
  assert.deepEqual(started.activity, {
    status: "searching",
    requestId: 1,
    query: "Wohnungen",
  });
  assert.equal(started.nextRequestId, 2);
  assert.equal(
    landingReducer(typed("   "), { type: "submitRequested" }).activity.status,
    "idle",
  );
  assert.equal(
    landingReducer(started, { type: "submitRequested" }).nextRequestId,
    2,
  );
});

test("search outcomes apply only to the active requestId", () => {
  const idle = initialLandingState();
  assert.deepEqual(
    landingReducer(idle, { type: "searchSucceeded", requestId: 1 }),
    idle,
  );
  assert.deepEqual(
    landingReducer(idle, {
      type: "searchFailed",
      requestId: 1,
      error: "network",
    }),
    idle,
  );

  const started = searching();
  const requestId = activeRequestId(started);
  assert.deepEqual(
    landingReducer(started, {
      type: "searchSucceeded",
      requestId: requestId + 1,
    }),
    started,
  );
  assert.deepEqual(
    landingReducer(started, {
      type: "searchFailed",
      requestId: requestId + 1,
      error: "network",
    }),
    started,
  );
});

test("a resolved search enters navigating and marks required widgets verified", () => {
  const withoutWidget = searching();
  const navNoWidget = landingReducer(withoutWidget, {
    type: "searchSucceeded",
    requestId: activeRequestId(withoutWidget),
  });
  assert.deepEqual(navNoWidget.activity, { status: "navigating" });
  assert.deepEqual(navNoWidget.widget, { status: "not_required" });
  assert.equal(isSearching(navNoWidget), false);
  assert.equal(isNavigating(navNoWidget), true);
  assert.equal(isBusy(navNoWidget), true);
  assert.equal(canSearch(navNoWidget), false);
  assert.equal(currentError(navNoWidget), null);

  const withReadyToken = landingReducer(
    landingReducer(typed("Wohnungen", REQUIRED_VERIFICATION), {
      type: "widgetTokenReceived",
      token: "tok-1",
    }),
    { type: "submitRequested" },
  );
  const navVerified = landingReducer(withReadyToken, {
    type: "searchSucceeded",
    requestId: activeRequestId(withReadyToken),
  });
  assert.deepEqual(navVerified.activity, { status: "navigating" });
  assert.deepEqual(navVerified.widget, { status: "verified" });
});

test("typing while navigating returns cleanly to idle with the updated question", () => {
  const started = searching();
  const navigating = landingReducer(started, {
    type: "searchSucceeded",
    requestId: activeRequestId(started),
  });
  const edited = landingReducer(navigating, {
    type: "questionChanged",
    value: "Wohnungen in Berlin",
  });
  assert.deepEqual(edited.activity, { status: "idle", error: null });
  assert.equal(edited.question, "Wohnungen in Berlin");
  assert.equal(isBusy(edited), false);
  assert.equal(canSearch(edited), true);
});

test("empty submit and search failures are ignored while navigating", () => {
  const started = searching();
  const navigating = landingReducer(started, {
    type: "searchSucceeded",
    requestId: activeRequestId(started),
  });
  assert.deepEqual(
    landingReducer(navigating, { type: "submitRequested" }),
    navigating,
  );
  assert.deepEqual(
    landingReducer(navigating, {
      type: "searchFailed",
      requestId: activeRequestId(started),
      error: "network",
    }),
    navigating,
  );
});

test("a failed search returns to idle with the error code", () => {
  const started = searching();
  const state = landingReducer(started, {
    type: "searchFailed",
    requestId: activeRequestId(started),
    error: "no_match",
  });
  assert.deepEqual(state.activity, { status: "idle", error: "no_match" });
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
  assert.equal(state.question, "How do housing plans work?");
  assert.deepEqual(state.activity, { status: "idle", error: null });
  assert.equal(canSearch(state), true);
  assert.equal(isBusy(state), false);
});

test("draftRestored only populates an empty idle input", () => {
  assert.equal(
    landingReducer(initialLandingState(), {
      type: "draftRestored",
      value: "Housing costs?",
    }).question,
    "Housing costs?",
  );
  assert.equal(
    landingReducer(typed("Already typing"), {
      type: "draftRestored",
      value: "Housing costs?",
    }).question,
    "Already typing",
  );
  assert.equal(
    landingReducer(searching(), {
      type: "draftRestored",
      value: "Other",
    }).activity.status,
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
    const started = searching();
    const failed = landingReducer(started, {
      type: "searchFailed",
      requestId: activeRequestId(started),
      error: code,
    });
    assert.deepEqual(failed.activity, { status: "idle", error: code });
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
    const started = searching("Wohnungen");
    const failed = landingReducer(started, {
      type: "searchFailed",
      requestId: activeRequestId(started),
      error: "rate_limited",
      rateLimitReason: reason,
    });
    assert.deepEqual(failed.activity, {
      status: "idle",
      error: "rate_limited",
      rateLimitReason: reason,
    });
  }
});

test("verification widget lifecycle handles ready token, interactive challenge, timeout, and zero auto-reset", () => {
  for (const code of [
    "verification_required",
    "verification_failed",
    "verification_unavailable",
  ] as const) {
    assert.equal(toErrorCode(code), code);
  }

  // Submitting while pending enters verifying without resetting widget.
  const idlePending = typed("Wohnungen", REQUIRED_VERIFICATION);
  const verifying = landingReducer(idlePending, { type: "submitRequested" });
  assert.deepEqual(verifying.activity, { status: "verifying" });
  assert.equal(verifying.widgetResetNonce, 0);
  assert.equal(isVerifying(verifying), true);
  assert.equal(isBusy(verifying), true);
  assert.equal(canSearch(verifying), false);

  // Ready token submits straight into searching with turnstileToken and marks widget needs_reset.
  const withToken = landingReducer(idlePending, {
    type: "widgetTokenReceived",
    token: "tok-ready",
  });
  assert.deepEqual(withToken.widget, { status: "ready", token: "tok-ready" });
  assert.equal(withToken.activity, idlePending.activity);

  const directSearch = landingReducer(withToken, { type: "submitRequested" });
  assert.deepEqual(directSearch.activity, {
    status: "searching",
    requestId: 1,
    query: "Wohnungen",
    turnstileToken: "tok-ready",
  });
  assert.deepEqual(directSearch.widget, { status: "needs_reset" });

  // Token arriving while verifying auto-advances straight into searching.
  const tokenWhileVerifying = landingReducer(verifying, {
    type: "widgetTokenReceived",
    token: "tok-after-submit",
  });
  assert.deepEqual(tokenWhileVerifying.activity, {
    status: "searching",
    requestId: 1,
    query: "Wohnungen",
    turnstileToken: "tok-after-submit",
  });
  assert.deepEqual(tokenWhileVerifying.widget, { status: "needs_reset" });

  // Token arriving during an active search preserves the activity reference so fetches are not aborted.
  const tokenDuringSearch = landingReducer(directSearch, {
    type: "widgetTokenReceived",
    token: "tok-background",
  });
  assert.equal(tokenDuringSearch.activity, directSearch.activity);
  assert.deepEqual(tokenDuringSearch.widget, {
    status: "ready",
    token: "tok-background",
  });

  // Interactive callback during verifying switches to calm interactive mode and blocks timeout.
  const interactiveVerifying = landingReducer(verifying, {
    type: "widgetInteractive",
  });
  assert.deepEqual(interactiveVerifying.activity, {
    status: "verifying",
    interactive: true,
  });
  assert.deepEqual(interactiveVerifying.widget, { status: "interactive" });
  assert.deepEqual(
    landingReducer(interactiveVerifying, { type: "verificationTimedOut" }),
    interactiveVerifying,
  );

  // Non-interactive timeout returns to idle without resetting widget.
  const timedOut = landingReducer(verifying, { type: "verificationTimedOut" });
  assert.deepEqual(timedOut.activity, {
    status: "idle",
    error: "verification_required",
  });
  assert.equal(timedOut.widgetResetNonce, 0);

  // Expiry and error stay silent in idle and never increment widgetResetNonce.
  const idleExpired = landingReducer(idlePending, { type: "widgetExpired" });
  assert.equal(idleExpired.activity, idlePending.activity);
  assert.deepEqual(idleExpired.widget, { status: "needs_reset" });
  assert.equal(idleExpired.widgetResetNonce, 0);

  const idleErrored = landingReducer(idlePending, {
    type: "widgetErrored",
    kind: "failed",
  });
  assert.equal(idleErrored.activity, idlePending.activity);
  assert.deepEqual(idleErrored.widget, { status: "failed" });
  assert.equal(idleErrored.widgetResetNonce, 0);

  // Expiry and error during verifying fail loudly with zero auto-reset.
  const expiredVerifying = landingReducer(verifying, { type: "widgetExpired" });
  assert.deepEqual(expiredVerifying.activity, {
    status: "idle",
    error: "verification_expired",
  });
  assert.deepEqual(expiredVerifying.widget, { status: "needs_reset" });
  assert.equal(expiredVerifying.widgetResetNonce, 0);

  const failedVerifying = landingReducer(verifying, {
    type: "widgetErrored",
    kind: "failed",
  });
  assert.deepEqual(failedVerifying.activity, {
    status: "idle",
    error: "verification_failed",
  });
  assert.deepEqual(failedVerifying.widget, { status: "failed" });
  assert.equal(failedVerifying.widgetResetNonce, 0);

  const unavailableVerifying = landingReducer(verifying, {
    type: "widgetErrored",
    kind: "unavailable",
  });
  assert.deepEqual(unavailableVerifying.activity, {
    status: "idle",
    error: "verification_unavailable",
  });
  assert.deepEqual(unavailableVerifying.widget, { status: "unavailable" });
  assert.equal(unavailableVerifying.widgetResetNonce, 0);

  // Explicit submit from needs_reset or failed increments widgetResetNonce once and re-enters verifying.
  const retriedFromExpired = landingReducer(expiredVerifying, {
    type: "submitRequested",
  });
  assert.deepEqual(retriedFromExpired.activity, { status: "verifying" });
  assert.deepEqual(retriedFromExpired.widget, { status: "pending" });
  assert.equal(retriedFromExpired.widgetResetNonce, 1);

  const blockedUnavailable = landingReducer(unavailableVerifying, {
    type: "submitRequested",
  });
  assert.deepEqual(blockedUnavailable.activity, {
    status: "idle",
    error: "verification_unavailable",
  });
  assert.equal(blockedUnavailable.widgetResetNonce, 0);

  const retriedUnavailable = landingReducer(unavailableVerifying, {
    type: "submitRequested",
    forceWidgetReset: true,
  });
  assert.deepEqual(retriedUnavailable.activity, { status: "verifying" });
  assert.deepEqual(retriedUnavailable.widget, { status: "pending" });
  assert.equal(retriedUnavailable.widgetResetNonce, 1);

  // widgetRemounted resets pending and clears interactive flag while verifying, leaving verified/not_required untouched.
  const remounted = landingReducer(interactiveVerifying, {
    type: "widgetRemounted",
  });
  assert.deepEqual(remounted.widget, { status: "pending" });
  assert.deepEqual(remounted.activity, { status: "verifying" });

  const verifiedIdle = typed("Wohnungen", VERIFIED_VERIFICATION);
  assert.deepEqual(
    landingReducer(verifiedIdle, { type: "widgetRemounted" }),
    verifiedIdle,
  );
});

test("verification errors from /api/select re-arm widget cleanly for verified and unverified sessions", () => {
  const verifiedSearch = searching("Wohnungen", VERIFIED_VERIFICATION);
  const expiredCookie = landingReducer(verifiedSearch, {
    type: "searchFailed",
    requestId: activeRequestId(verifiedSearch),
    error: "verification_required",
  });
  assert.deepEqual(expiredCookie.widget, { status: "pending" });
  assert.deepEqual(expiredCookie.activity, {
    status: "idle",
    error: "verification_required",
  });

  const withToken = landingReducer(typed("Wohnungen", REQUIRED_VERIFICATION), {
    type: "widgetTokenReceived",
    token: "tok-bad",
  });
  const tokenSearch = landingReducer(withToken, { type: "submitRequested" });
  const badToken = landingReducer(tokenSearch, {
    type: "searchFailed",
    requestId: activeRequestId(tokenSearch),
    error: "verification_failed",
  });
  assert.deepEqual(badToken.widget, { status: "needs_reset" });
  assert.equal(badToken.widgetResetNonce, 0);
});
