import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../src/dip/constants.js";
import type { Dossier } from "../src/dip/explain/types.js";
import { selectAnswer } from "../src/reader/selection.js";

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

const selectedAnswer = (selection: ReturnType<typeof selectAnswer>) => {
  assert.equal(selection.kind, "selected");
  if (selection.kind !== "selected") throw new Error("expected a selection");
  return selection;
};

const above = PROCEEDING_EVIDENCE_FLOOR.de + 0.1;

test("a cold selection reports every match above the floor, not just the cap", () => {
  const dossiers = Array.from(
    { length: MULTI_PROCEEDING_LIMIT + 2 },
    (_, index) => dossier(`${index}`, above - index * 0.01),
  );
  const selection = selectedAnswer(selectAnswer(dossiers, { language: "de" }));
  assert.equal(selection.dossiers.length, MULTI_PROCEEDING_LIMIT);
  assert.equal(selection.matched, MULTI_PROCEEDING_LIMIT + 2);
});

test("show all lifts the cap but keeps the evidence floor", () => {
  const dossiers = [
    ...Array.from({ length: MULTI_PROCEEDING_LIMIT + 2 }, (_, index) =>
      dossier(`${index}`, above - index * 0.01),
    ),
    dossier("below", PROCEEDING_EVIDENCE_FLOOR.de - 0.01),
  ];
  const selection = selectedAnswer(
    selectAnswer(dossiers, { language: "de", all: true }),
  );
  assert.equal(selection.dossiers.length, MULTI_PROCEEDING_LIMIT + 2);
  assert.equal(selection.matched, MULTI_PROCEEDING_LIMIT + 2);
});

test("a pinned proceeding below the floor keeps its section and the full match count", () => {
  const selection = selectedAnswer(
    selectAnswer(
      [dossier("1", above), dossier("2", above), dossier("9", 0.01)],
      {
        language: "de",
        proceedingApiIds: ["9"],
      },
    ),
  );
  assert.deepEqual(
    selection.dossiers.map((item) => item.apiId),
    ["9"],
  );
  // The count is the union of the pin and the above-floor matches, so
  // "show all" can render exactly that set.
  assert.equal(selection.matched, 3);
});

test("show all keeps the pin and adds the other matches", () => {
  const selection = selectedAnswer(
    selectAnswer(
      [dossier("1", above), dossier("2", above), dossier("9", 0.01)],
      {
        language: "de",
        proceedingApiIds: ["9"],
        all: true,
      },
    ),
  );
  assert.deepEqual(selection.dossiers.map((item) => item.apiId).sort(), [
    "1",
    "2",
    "9",
  ]);
  assert.equal(selection.matched, 3);
});

test("a pinned proceeding outside the search results is an error", () => {
  const selection = selectAnswer([dossier("1", above)], {
    language: "de",
    proceedingApiIds: ["9"],
  });
  assert.equal(selection.kind, "error");
  assert.equal(selection.code, "proceeding_not_found");
});

test("a search with no match or only orphan timelines reports why", () => {
  const empty = selectAnswer([], { language: "en" });
  assert.equal(empty.kind, "error");
  assert.equal(empty.code, "no_match");

  const orphan = selectAnswer([dossier("1", above, true)], { language: "en" });
  assert.equal(orphan.kind, "error");
  assert.equal(orphan.code, "proceeding_missing");
});

test("a match below the floor abstains with an empty selected set", () => {
  const selection = selectAnswer(
    [dossier("1", PROCEEDING_EVIDENCE_FLOOR.de - 0.01)],
    { language: "de" },
  );
  assert.deepEqual(selection, { kind: "selected", dossiers: [], matched: 0 });
});
