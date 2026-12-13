import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldFocusAskTarget } from "../app/(reader)/ask/focus-policy.js";

test("moves focus to the /ask target when focus dropped to body, root, or null without a hash", () => {
  assert.equal(shouldFocusAskTarget({ activeTag: "BODY", hash: "" }), true);
  assert.equal(shouldFocusAskTarget({ activeTag: "HTML", hash: "" }), true);
  assert.equal(shouldFocusAskTarget({ activeTag: null, hash: "" }), true);
  assert.equal(shouldFocusAskTarget({ activeTag: "body", hash: "#" }), true);
});

test("does not steal focus when the URL carries an in-page hash target", () => {
  assert.equal(
    shouldFocusAskTarget({ activeTag: "BODY", hash: "#answer-section" }),
    false,
  );
  assert.equal(
    shouldFocusAskTarget({ activeTag: null, hash: "#follow-up" }),
    false,
  );
});

test("does not steal focus when the reader already focused an element on /ask", () => {
  assert.equal(shouldFocusAskTarget({ activeTag: "BUTTON", hash: "" }), false);
  assert.equal(shouldFocusAskTarget({ activeTag: "INPUT", hash: "" }), false);
  assert.equal(shouldFocusAskTarget({ activeTag: "A", hash: "" }), false);
  assert.equal(shouldFocusAskTarget({ activeTag: "H1", hash: "" }), false);
});
