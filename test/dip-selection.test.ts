import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../src/dip/constants.js";
import type { Dossier } from "../src/dip/explain/types.js";
import {
  requestedProceedings,
  selectProceedings,
} from "../src/dip/search/selection.js";

const dossier = (
  apiId: string,
  strongestEvidence: number,
  parentMissing = false,
) =>
  ({
    apiId,
    parentMissing,
    title: `Proceeding ${apiId}`,
    ranking: { strongestEvidence },
  }) as Dossier;

const ids = (selection: ReturnType<typeof selectProceedings>) =>
  selection.kind === "selected"
    ? selection.dossiers.map((item) => item.apiId)
    : [];

test("every proceeding above the floor joins the answer, strongest first", () => {
  const selection = selectProceedings(
    [
      dossier("1", 0.62),
      dossier("2", 0.81),
      dossier("3", PROCEEDING_EVIDENCE_FLOOR.de),
      dossier("4", PROCEEDING_EVIDENCE_FLOOR.de - 0.001),
    ],
    "de",
  );
  assert.equal(selection.kind, "selected");
  assert.deepEqual(ids(selection), ["2", "1", "3"]);
  assert.equal(selection.matched, 3);
});

test("the cap keeps the strongest included proceedings", () => {
  const selection = selectProceedings(
    Array.from({ length: MULTI_PROCEEDING_LIMIT + 2 }, (_, index) =>
      dossier(`${index}`, 0.9 - index * 0.01),
    ),
    "de",
  );
  assert.equal(selection.kind, "selected");
  assert.equal(ids(selection).length, MULTI_PROCEEDING_LIMIT);
  assert.deepEqual(ids(selection), ["0", "1", "2"]);
  assert.equal(selection.matched, MULTI_PROCEEDING_LIMIT + 2);
});

test("show all returns every proceeding above the floor", () => {
  const selection = selectProceedings(
    Array.from({ length: MULTI_PROCEEDING_LIMIT + 2 }, (_, index) =>
      dossier(`${index}`, 0.9 - index * 0.01),
    ),
    "de",
    { all: true },
  );
  assert.equal(selection.kind, "selected");
  assert.equal(ids(selection).length, MULTI_PROCEEDING_LIMIT + 2);
  assert.equal(selection.matched, MULTI_PROCEEDING_LIMIT + 2);
});

test("no proceeding above the floor abstains without asking the reader", () => {
  const selection = selectProceedings(
    [dossier("1", PROCEEDING_EVIDENCE_FLOOR.de - 0.01)],
    "de",
  );
  assert.equal(selection.kind, "below_floor");
});

test("an empty search has nothing to include or report", () => {
  assert.equal(selectProceedings([], "en").kind, "no_match");
});

test("orphan timelines never join the answer or stand in for a candidate", () => {
  const selection = selectProceedings(
    [dossier("orphan", 0.95, true), dossier("1", 0.8)],
    "de",
  );
  assert.equal(selection.kind, "selected");
  assert.deepEqual(ids(selection), ["1"]);
  assert.equal(
    selectProceedings([dossier("o", 0.95, true)], "de").kind,
    "parent_missing",
  );
});

test("an English question uses the English floor", () => {
  // A record that clears the English floor but not the German one: measured
  // English questions score lower against the same German records.
  const score =
    (PROCEEDING_EVIDENCE_FLOOR.en + PROCEEDING_EVIDENCE_FLOOR.de) / 2;
  assert.equal(selectProceedings([dossier("1", score)], "en").kind, "selected");
  assert.equal(
    selectProceedings([dossier("1", score)], "de").kind,
    "below_floor",
  );
});

test("requested ids resolve strongest first, independent of URL order", () => {
  const dossiers = [dossier("1", 0.6), dossier("2", 0.9), dossier("3", 0.75)];
  assert.deepEqual(
    requestedProceedings(dossiers, ["1", "2"])?.map((item) => item.apiId),
    ["2", "1"],
  );
});

test("a requested id outside the search results is reported as missing", () => {
  assert.equal(requestedProceedings([dossier("1", 0.9)], ["1", "2"]), null);
});

test("a requested proceeding does not have to clear the evidence floor", () => {
  assert.deepEqual(
    requestedProceedings([dossier("1", 0.01)], ["1"])?.map(
      (item) => item.apiId,
    ),
    ["1"],
  );
});
