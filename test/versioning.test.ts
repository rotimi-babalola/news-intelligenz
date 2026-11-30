import assert from "node:assert/strict";
import { test } from "node:test";
import { captureVersion } from "../src/versioning.js";

test("new and changed content receive the next preserved version number", async () => {
  for (const latest of [null, { versionNo: 4, contentHash: "old" }]) {
    const inserted: number[] = [];
    const outcome = await captureVersion("new", {
      latestVersion: async () => latest,
      createVersion: async (versionNo) => inserted.push(versionNo),
    });
    const expected = latest ? 5 : 1;
    assert.deepEqual(outcome, { status: "added", versionNo: expected });
    assert.deepEqual(inserted, [expected]);
  }
});

test("unchanged content returns the existing version without inserting", async () => {
  const outcome = await captureVersion("same", {
    latestVersion: async () => ({ versionNo: 3, contentHash: "same" }),
    createVersion: async () => assert.fail("must not insert unchanged content"),
  });
  assert.deepEqual(outcome, { status: "unchanged", versionNo: 3 });
});

test("a version with no text hash does not match extracted content", async () => {
  const outcome = await captureVersion("text", {
    latestVersion: async () => ({ versionNo: 1, contentHash: null }),
    createVersion: async (versionNo) => assert.equal(versionNo, 2),
  });
  assert.deepEqual(outcome, { status: "added", versionNo: 2 });
});

test("an identical competing write returns the winning version number", async () => {
  let latest = { versionNo: 1, contentHash: "old" };
  const outcome = await captureVersion("new", {
    latestVersion: async () => latest,
    createVersion: async () => {
      latest = { versionNo: 2, contentHash: "new" };
      throw { code: "P2002" };
    },
  });
  assert.deepEqual(outcome, { status: "duplicate", versionNo: 2 });
});

test("conflicting content and unrelated write failures remain errors", async () => {
  for (const error of [{ code: "P2002" }, new Error("connection lost")]) {
    await assert.rejects(
      captureVersion("new", {
        latestVersion: async () => ({ versionNo: 2, contentHash: "different" }),
        createVersion: async () => {
          throw error;
        },
      }),
      (actual) => actual === error,
    );
  }
});
