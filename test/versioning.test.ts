import assert from "node:assert/strict";
import { test } from "node:test";
import { captureVersion, captureVersions } from "../src/versioning.js";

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

test("captureVersions batches hash comparison and falls back on P2002 races", async () => {
  const existing = new Map([
    ["keep", { versionNo: 2, contentHash: "same" }],
    ["update", { versionNo: 1, contentHash: "old" }],
  ]);
  const a = { key: "keep", hash: "same" };
  const b = { key: "update", hash: "v2" };
  const c = { key: "update", hash: "v3" };
  const d = { key: "fresh", hash: "v1" };
  const batchInserted: [string, number][] = [];
  const outcomes = await captureVersions([a, b, c, d], {
    latestVersions: async () => existing,
    createVersions: async (entries) => {
      for (const { item, versionNo } of entries)
        batchInserted.push([item.key, versionNo]);
    },
    latestVersion: async () => assert.fail("fallback must not run"),
    createVersion: async () => assert.fail("fallback must not run"),
  });
  assert.deepEqual(outcomes.get(a), { status: "unchanged", versionNo: 2 });
  assert.deepEqual(outcomes.get(b), { status: "added", versionNo: 2 });
  assert.deepEqual(outcomes.get(c), { status: "added", versionNo: 3 });
  assert.deepEqual(outcomes.get(d), { status: "added", versionNo: 1 });
  assert.deepEqual(batchInserted, [
    ["update", 2],
    ["update", 3],
    ["fresh", 1],
  ]);

  // On a concurrent unique-constraint race, fall back per item cleanly.
  const raceItem = { key: "race", hash: "winner" };
  const raceOutcomes = await captureVersions([raceItem], {
    latestVersions: async () => new Map(),
    createVersions: async () => {
      throw { code: "P2002" };
    },
    latestVersion: async () => ({ versionNo: 1, contentHash: "winner" }),
    createVersion: async () => assert.fail("already stored by rival"),
  });
  assert.deepEqual(raceOutcomes.get(raceItem), {
    status: "unchanged",
    versionNo: 1,
  });
});
