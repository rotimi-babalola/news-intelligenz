import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReaderGroupedAnswer } from "../src/reader/grouped.js";
import type { SwitchCandidate } from "../src/reader/follow-up.js";
import {
  buildSwitchHref,
  followUpReducer,
  initialFollowUpState,
  toFollowUpErrorCode,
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

const candidate: SwitchCandidate = {
  apiId: "340641",
  title: "Finanzierung der Hochschulen für angewandte Wissenschaften",
  type: "Minor interpellation",
};

test("follow-up starts idle and rejects empty submission", () => {
  const initial = initialFollowUpState();
  assert.equal(initial.activity.status, "idle");
  assert.deepEqual(initial.turns, []);

  const empty = followUpReducer(initial, { type: "submitRequested" });
  assert.equal(empty.activity.status, "idle");
  if (empty.activity.status === "idle")
    assert.equal(empty.activity.error, "empty");
});

test("submitting and resolving appends a fresh turn with its own answer and clears draft", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "  When does it take effect?  ",
  });
  state = followUpReducer(state, { type: "submitRequested" });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  const { requestId } = state.activity;
  assert.equal(state.activity.question, "When does it take effect?");

  // Duplicate submit while in flight is ignored.
  const duplicate = followUpReducer(state, { type: "submitRequested" });
  assert.deepEqual(duplicate, state);

  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId,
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
  state = followUpReducer(state, { type: "submitRequested" });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;

  const stale = followUpReducer(state, {
    type: "requestAnswered",
    requestId: state.activity.requestId + 99,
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
  state = followUpReducer(state, { type: "submitRequested" });
  if (state.activity.status !== "submitting")
    throw new Error("expected submitting");

  state = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: state.activity.requestId,
    candidate,
  });
  assert.equal(state.turns.length, 0);
  assert.equal(state.activity.status, "switch_prompted");
  if (state.activity.status !== "switch_prompted") return;
  assert.deepEqual(state.activity.candidate, candidate);

  // Declining re-submits pinned-only and carries the declined candidate forward.
  state = followUpReducer(state, { type: "switchDeclined" });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.deepEqual(state.activity.declinedCandidate, candidate);

  state = followUpReducer(state, {
    type: "requestAnswered",
    requestId: state.activity.requestId,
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

test("failed follow-up preserves the question for retry and maps unknown error codes safely", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "Who objected?",
  });
  state = followUpReducer(state, { type: "submitRequested" });
  if (state.activity.status !== "submitting")
    throw new Error("expected submitting");

  state = followUpReducer(state, {
    type: "requestFailed",
    requestId: state.activity.requestId,
    error: "search_failed",
  });
  assert.equal(state.activity.status, "idle");
  if (state.activity.status === "idle") {
    assert.equal(state.activity.error, "search_failed");
    assert.equal(state.activity.failedQuestion, "Who objected?");
  }
  assert.equal(state.draft, "Who objected?");
  assert.equal(
    toFollowUpErrorCode("proceeding_not_found"),
    "proceeding_not_found",
  );
  assert.equal(toFollowUpErrorCode("unknown_code"), "generation_failed");
});

test("retrying a failed post-decline request preserves declinedCandidate so forcePinned holds", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "draftChanged",
    value: "What funding do universities receive?",
  });
  state = followUpReducer(state, { type: "submitRequested" });
  if (state.activity.status !== "submitting")
    throw new Error("expected submitting");
  state = followUpReducer(state, {
    type: "requestPromptedSwitch",
    requestId: state.activity.requestId,
    candidate,
  });
  state = followUpReducer(state, { type: "switchDeclined" });
  if (state.activity.status !== "submitting")
    throw new Error("expected submitting");
  state = followUpReducer(state, {
    type: "requestFailed",
    requestId: state.activity.requestId,
    error: "network",
  });
  state = followUpReducer(state, { type: "retryRequested" });
  assert.equal(state.activity.status, "submitting");
  if (state.activity.status !== "submitting") return;
  assert.deepEqual(state.activity.declinedCandidate, candidate);
});

test("reloadCleared flag sets and clears cleanly, and buildSwitchHref preserves language and candidate pin", () => {
  let state = followUpReducer(initialFollowUpState(), {
    type: "reloadCleared",
  });
  assert.equal(state.clearedOnReload, true);
  state = followUpReducer(state, { type: "dismissReloadNotice" });
  assert.equal(state.clearedOnReload, false);

  assert.equal(
    buildSwitchHref({
      question: "What funding do universities receive?",
      candidateApiId: "340641",
      language: "en",
    }),
    "/ask?q=What+funding+do+universities+receive%3F&l=en&p=340641",
  );
});
