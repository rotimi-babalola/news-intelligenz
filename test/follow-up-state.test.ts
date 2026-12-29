import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReaderGroupedAnswer } from "../src/reader/grouped.js";
import type { SwitchCandidate } from "../src/reader/follow-up.js";
import { isRetryableRateLimitReason } from "../src/reader/access-policy.js";
import {
  buildSwitchHref,
  followUpReducer,
  initialFollowUpState,
  parseFollowUpResponse,
  shouldShowReloadNotice,
} from "../app/(reader)/ask/follow-up-state.js";

const sampleAnswer = (text: string): ReaderGroupedAnswer => ({
  language: "en",
  status: "supported",
  matched: 1,
  limitation: null,
  sections: [
    {
      proceeding: {
        apiId: "339848",
        title: "Stromnetzentgelte",
        type: "Minor interpellation",
        deliberationState: "Answered",
        lastActivity: "2026-10-14",
      },
      reason: "answered",
      answer: {
        language: "en",
        status: "supported",
        shortAnswer: [
          {
            text,
            citation: {
              kind: "document",
              label: "Document, page 1",
              url: "/source/document/1?page=1",
            },
          },
        ],
        limitation: null,
      },
    },
  ],
});

const failedSectionAnswer = (): ReaderGroupedAnswer => ({
  language: "en",
  status: "partial",
  matched: 1,
  limitation: "The answer could not be generated.",
  sections: [
    {
      proceeding: {
        apiId: "339848",
        title: "Stromnetzentgelte",
        type: "Minor interpellation",
        deliberationState: "Answered",
        lastActivity: "2026-10-14",
      },
      reason: "provider_busy",
      answer: {
        language: "en",
        status: "abstain",
        limitation: null,
      },
    },
  ],
});

const candidate: SwitchCandidate = {
  apiId: "340641",
  title: "Finanzierung der Hochschulen für angewandte Wissenschaften",
  type: "Minor interpellation",
};

test("follow-up starts idle and rejects empty submission", () => {
  const initial = initialFollowUpState();
  assert.equal(initial.activity.status, "idle");
  assert.deepEqual(initial.turns, []);

  const empty = followUpReducer(initial, {
    type: "submitRequested",
    requestId: 1,
  });
  assert.equal(empty.activity.status, "idle");
  if (empty.activity.status === "idle")
    assert.equal(empty.activity.error, "empty");
});

test("submitting and resolving appends a fresh turn with its own answer and clears draft", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "  When does it take effect?  ",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.equal(state.activity.requestId, 1);
  assert.equal(state.activity.pending.question, "When does it take effect?");

  // Duplicate submit while in flight is ignored.
  const duplicate = followUpReducer(state, {
    type: "submitRequested",
    requestId: 2,
  });
  assert.deepEqual(duplicate, state);

  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId: 1,
    answer: sampleAnswer("From 1 January 2029."),
  });
  assert.equal(state.activity.status, "idle");
  assert.equal(state.draft, "");
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0]?.question, "When does it take effect?");
  assert.equal(state.turns[0]?.declinedCandidate, undefined);
});

test("stale or out-of-order responses are ignored by requestId guard", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "First follow-up",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;

  const stale = followUpReducer(state, {
    type: "requestAnswered",
    requestId: 99,
    answer: sampleAnswer("Stale answer"),
  });
  assert.equal(stale.activity.status, "submitting");
  assert.equal(stale.turns.length, 0);
});

test("switch prompt holds candidate without appending a turn, and declining records the reason on the answered turn", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "What funding do universities receive?",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  state = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: 1,
    candidate,
  });
  assert.equal(state.turns.length, 0);
  assert.equal(state.activity.status, "switch_prompted");
  if (state.activity.status !== "switch_prompted") return;
  assert.deepEqual(state.activity.candidate, candidate);

  // Declining re-submits pinned-only and carries the declined candidate forward.
  state = followUpReducer(state, { type: "switchDeclined", requestId: 2 });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.deepEqual(state.activity.pending.declinedCandidate, candidate);

  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId: 2,
    answer: {
      language: "en",
      status: "abstain",
      matched: 0,
      sections: [],
      limitation: "The stored evidence does not answer this question.",
    },
  });
  assert.equal(state.activity.status, "idle");
  assert.equal(state.turns.length, 1);
  assert.deepEqual(state.turns[0]?.declinedCandidate, candidate);
  assert.equal(state.turns[0]?.answer.status, "abstain");
});

test("editing the draft dismisses a stale switch prompt", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "What funding do universities receive?",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  state = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: 1,
    candidate,
  });
  assert.equal(state.activity.status, "switch_prompted");

  state = followUpReducer(state, {
    type: "draftChanged",
    value: "When does the grid charge reform start?",
  });
  assert.equal(state.activity.status, "idle");
  assert.equal(state.draft, "When does the grid charge reform start?");
});

test("retrying a failed turn card replaces that turn in place without wiping an unrelated draft", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "When does it take effect?",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId: 1,
    answer: failedSectionAnswer(),
  });
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0]?.answer.sections[0]?.reason, "provider_busy");

  state = followUpReducer(state, {
    type: "draftChanged",
    value: "Next question in progress",
  });
  state = followUpReducer(state, {
    type: "turnRetryRequested",
    requestId: 2,
    turnId: 1,
  });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.equal(state.activity.pending.replaceTurnId, 1);
  assert.equal(state.activity.pending.forcePinned, true);
  assert.equal(state.activity.pending.question, "When does it take effect?");

  // An unexpected switch response during an in-place retry is ignored so
  // replaceTurnId is never lost.
  const ignoredSwitch = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: 2,
    candidate,
  });
  assert.deepEqual(ignoredSwitch, state);

  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId: 2,
    answer: sampleAnswer("From 1 January 2029."),
  });
  assert.equal(state.activity.status, "idle");
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0]?.id, 1);
  assert.equal(state.turns[0]?.answer.status, "supported");
  assert.equal(state.draft, "Next question in progress");
});

test("failed follow-up preserves the question for retry and maps unknown error codes safely", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "Who objected?",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  state = followUpReducer(state, {
    type: "requestFailed",
    requestId: 1,
    error: "search_failed",
  });
  assert.equal(state.activity.status, "idle");
  if (state.activity.status === "idle") {
    assert.equal(state.activity.error, "search_failed");
    assert.equal(state.activity.failed?.question, "Who objected?");
  }
  assert.equal(state.draft, "Who objected?");
  assert.deepEqual(
    parseFollowUpResponse(false, { error: { code: "proceeding_not_found" } }),
    { kind: "error", error: "proceeding_not_found" },
  );
  assert.deepEqual(
    parseFollowUpResponse(false, { error: { code: "unknown_code" } }),
    { kind: "error", error: "generation_failed" },
  );
});

test("retrying a failed post-decline request preserves declinedCandidate so forcePinned holds", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "What funding do universities receive?",
  });
  state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
  state = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: 1,
    candidate,
  });
  state = followUpReducer(state, { type: "switchDeclined", requestId: 2 });
  state = followUpReducer(state, {
    type: "requestFailed",
    requestId: 2,
    error: "network",
  });
  state = followUpReducer(state, { type: "retryRequested", requestId: 3 });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.equal(state.activity.pending.forcePinned, true);
  assert.deepEqual(state.activity.pending.declinedCandidate, candidate);
});

test("parseFollowUpResponse rejects malformed 200 payloads and narrows valid responses", () => {
  assert.deepEqual(parseFollowUpResponse(true, {}), {
    kind: "error",
    error: "generation_failed",
  });
  assert.deepEqual(parseFollowUpResponse(true, null), {
    kind: "error",
    error: "generation_failed",
  });
  assert.deepEqual(parseFollowUpResponse(true, { kind: "answer" }), {
    kind: "error",
    error: "generation_failed",
  });
  assert.deepEqual(
    parseFollowUpResponse(true, {
      kind: "answer",
      answer: { sections: [{}] },
    }),
    {
      kind: "error",
      error: "generation_failed",
    },
  );
  assert.deepEqual(
    parseFollowUpResponse(true, { kind: "switch", candidate: {} }),
    {
      kind: "error",
      error: "generation_failed",
    },
  );
  assert.deepEqual(
    parseFollowUpResponse(true, {
      kind: "switch",
      candidate: { apiId: "340641", title: 123, type: null },
    }),
    {
      kind: "error",
      error: "generation_failed",
    },
  );
  assert.deepEqual(
    parseFollowUpResponse(true, {
      kind: "switch",
      candidate: { apiId: "not-numeric", title: "Title", type: null },
    }),
    {
      kind: "error",
      error: "generation_failed",
    },
  );
  assert.deepEqual(
    parseFollowUpResponse(false, { error: { code: "search_failed" } }),
    {
      kind: "error",
      error: "search_failed",
    },
  );
  assert.deepEqual(parseFollowUpResponse(true, { kind: "switch", candidate }), {
    kind: "switch",
    candidate,
  });
  const answer = sampleAnswer("From 1 January 2029.");
  assert.deepEqual(parseFollowUpResponse(true, { kind: "answer", answer }), {
    kind: "answer",
    answer,
  });
});

test("reloadCleared flag sets and clears cleanly, reload detection ignores URL fragments, and buildSwitchHref preserves language and candidate pin", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "reloadCleared",
  });
  assert.equal(state.clearedOnReload, true);
  state = followUpReducer(state, { type: "dismissReloadNotice" });
  assert.equal(state.clearedOnReload, false);

  assert.equal(
    shouldShowReloadNotice({
      hadStoredTurns: true,
      hasWrittenInDocument: false,
      navigationType: "reload",
      navigationUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
      currentUrl:
        "http://127.0.0.1:3000/ask?q=test&l=en&p=339848#follow-up-question",
    }),
    true,
  );
  assert.equal(
    shouldShowReloadNotice({
      hadStoredTurns: true,
      hasWrittenInDocument: true,
      navigationType: "reload",
      navigationUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
      currentUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
    }),
    false,
  );
  assert.equal(
    shouldShowReloadNotice({
      hadStoredTurns: true,
      hasWrittenInDocument: false,
      navigationType: "navigate",
      navigationUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
      currentUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
    }),
    false,
  );
  assert.equal(
    shouldShowReloadNotice({
      hadStoredTurns: true,
      hasWrittenInDocument: false,
      navigationType: "reload",
      navigationUrl: "http://127.0.0.1:3000/ask?q=other&l=en&p=339848",
      currentUrl: "http://127.0.0.1:3000/ask?q=test&l=en&p=339848",
    }),
    false,
  );

  assert.equal(
    buildSwitchHref({
      question: "What funding do universities receive?",
      candidateApiId: "340641",
      language: "en",
    }),
    "/ask?q=What+funding+do+universities+receive%3F&l=en&p=340641",
  );
});

test("parseFollowUpResponse and followUpReducer preserve typed unauthorized, rate_limited, and service_paused errors", () => {
  for (const code of ["unauthorized", "service_paused"] as const) {
    assert.deepEqual(
      parseFollowUpResponse(false, {
        error: { code, message: "Refused" },
      }),
      { kind: "error", error: code },
    );

    let state = followUpReducer(initialFollowUpState(), {
      type: "draftChanged",
      value: "What changed in the committee?",
    });
    state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
    state = followUpReducer(state, {
      type: "requestFailed",
      requestId: 1,
      error: code,
    });
    assert.equal(state.activity.status, "idle");
    assert.equal(state.activity.error, code);
    assert.equal(state.draft, "What changed in the committee?");
  }

  for (const reason of [
    "burst",
    "concurrency",
    "personal_daily",
    "capacity",
  ] as const) {
    assert.deepEqual(
      parseFollowUpResponse(false, {
        error: { code: "rate_limited", reason, message: "Refused" },
      }),
      { kind: "error", error: "rate_limited", rateLimitReason: reason },
    );

    let state = followUpReducer(initialFollowUpState(), {
      type: "draftChanged",
      value: "What changed in the committee?",
    });
    state = followUpReducer(state, { type: "submitRequested", requestId: 1 });
    state = followUpReducer(state, {
      type: "requestFailed",
      requestId: 1,
      error: "rate_limited",
      rateLimitReason: reason,
    });
    assert.equal(state.activity.status, "idle");
    if (state.activity.status === "idle") {
      assert.equal(state.activity.error, "rate_limited");
      assert.equal(state.activity.rateLimitReason, reason);
    }
    assert.equal(state.draft, "What changed in the committee?");
  }

  assert.deepEqual(
    parseFollowUpResponse(false, {
      error: { code: "rate_limited", reason: "unexpected", message: "Refused" },
    }),
    { kind: "error", error: "rate_limited", rateLimitReason: "capacity" },
  );
  assert.equal(isRetryableRateLimitReason("burst"), true);
  assert.equal(isRetryableRateLimitReason("concurrency"), true);
  assert.equal(isRetryableRateLimitReason("personal_daily"), false);
  assert.equal(isRetryableRateLimitReason("capacity"), false);
  assert.equal(isRetryableRateLimitReason(undefined), false);

  const answer = sampleAnswer("From 1 January 2029.");
  assert.deepEqual(
    parseFollowUpResponse(true, {
      kind: "answer",
      answer,
      personalQuota: { remaining: 4, limit: 20 },
    }),
    {
      kind: "answer",
      answer,
      personalQuota: { remaining: 4, limit: 20 },
    },
  );
});
