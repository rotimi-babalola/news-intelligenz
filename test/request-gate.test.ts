import assert from "node:assert/strict";
import { test } from "node:test";
import { mayGenerateAnswer } from "../src/reader/request-gate.js";

const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name] ?? null,
});

test("a document navigation, a client route fetch and a headerless client may generate", () => {
  assert.equal(mayGenerateAnswer(headers({})), true);
  assert.equal(
    mayGenerateAnswer(headers({ "sec-fetch-dest": "document" })),
    true,
  );
  // Next hides the rsc header, so this is all a client route fetch leaves.
  assert.equal(mayGenerateAnswer(headers({ "sec-fetch-dest": "empty" })), true);
});

test("a subresource load may not generate", () => {
  for (const dest of ["image", "iframe", "script", "style"])
    assert.equal(mayGenerateAnswer(headers({ "sec-fetch-dest": dest })), false);
});
