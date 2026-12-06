import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../src/dip/constants.js";
import type { Dossier } from "../src/dip/explain/types.js";
import { selectForAnswer } from "../src/reader/ask.js";
import {
  askErrorHttpStatus,
  parseProceedingApiIds,
  selectAnswer,
} from "../src/reader/selection.js";

const unusedClient = {} as PrismaClient;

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

test("every proceeding above the floor joins the answer, strongest first", () => {
  const selection = selectedAnswer(
    selectAnswer(
      [
        dossier("1", 0.62),
        dossier("2", 0.81),
        dossier("3", PROCEEDING_EVIDENCE_FLOOR.de),
        dossier("4", PROCEEDING_EVIDENCE_FLOOR.de - 0.001),
      ],
      { language: "de" },
    ),
  );
  assert.deepEqual(
    selection.dossiers.map((item) => item.apiId),
    ["2", "1", "3"],
  );
  assert.equal(selection.matched, 3);
});

test("a cold selection reports every match above the floor, not just the cap", () => {
  const dossiers = Array.from(
    { length: MULTI_PROCEEDING_LIMIT + 2 },
    (_, index) => dossier(`${index}`, above - index * 0.01),
  );
  const selection = selectedAnswer(selectAnswer(dossiers, { language: "de" }));
  assert.equal(selection.dossiers.length, MULTI_PROCEEDING_LIMIT);
  assert.deepEqual(
    selection.dossiers.map((item) => item.apiId),
    ["0", "1", "2"],
  );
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

test("an English question uses the English evidence floor", () => {
  const score =
    (PROCEEDING_EVIDENCE_FLOOR.en + PROCEEDING_EVIDENCE_FLOOR.de) / 2;
  const english = selectedAnswer(
    selectAnswer([dossier("1", score)], { language: "en" }),
  );
  assert.deepEqual(
    english.dossiers.map((item) => item.apiId),
    ["1"],
  );
  const german = selectedAnswer(
    selectAnswer([dossier("1", score)], { language: "de" }),
  );
  assert.deepEqual(german, { kind: "selected", dossiers: [], matched: 0 });
});

test("pinned proceedings resolve strongest first, independent of URL order", () => {
  const selection = selectedAnswer(
    selectAnswer([dossier("1", 0.6), dossier("2", 0.9), dossier("3", 0.75)], {
      language: "de",
      proceedingApiIds: ["1", "2", "1"],
    }),
  );
  assert.deepEqual(
    selection.dossiers.map((item) => item.apiId),
    ["2", "1"],
  );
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

test("orphan timelines never enter cold or pinned selections", () => {
  const coldMixed = selectedAnswer(
    selectAnswer([dossier("orphan", 0.95, true), dossier("1", above)], {
      language: "de",
    }),
  );
  assert.deepEqual(
    coldMixed.dossiers.map((item) => item.apiId),
    ["1"],
  );

  const coldOrphan = selectAnswer([dossier("1", above, true)], {
    language: "en",
  });
  assert.equal(coldOrphan.kind, "error");
  assert.equal(coldOrphan.code, "proceeding_missing");

  const pinnedOrphan = selectAnswer(
    [dossier("99", 0.95, true), dossier("1", above)],
    { language: "de", proceedingApiIds: ["99"] },
  );
  assert.equal(pinnedOrphan.kind, "error");
  assert.equal(pinnedOrphan.code, "proceeding_missing");
});

test("an empty search reports no_match and below-floor abstains", () => {
  const empty = selectAnswer([], { language: "en" });
  assert.equal(empty.kind, "error");
  assert.equal(empty.code, "no_match");

  const below = selectAnswer(
    [dossier("1", PROCEEDING_EVIDENCE_FLOOR.de - 0.01)],
    { language: "de" },
  );
  assert.deepEqual(below, { kind: "selected", dossiers: [], matched: 0 });
});

test("parseProceedingApiIds filters invalid values, deduplicates, and caps", () => {
  assert.deepEqual(parseProceedingApiIds(undefined), []);
  assert.deepEqual(parseProceedingApiIds("123"), ["123"]);
  assert.deepEqual(
    parseProceedingApiIds(["bad", "1", "2", "1", "3", "4", "5"]),
    ["1", "2", "3"],
  );
  assert.equal(askErrorHttpStatus("search_failed"), 503);
  assert.equal(askErrorHttpStatus("no_match"), 404);
  assert.equal(askErrorHttpStatus("proceeding_missing"), 404);
  assert.equal(askErrorHttpStatus("proceeding_not_found"), 404);
});

test("selectForAnswer maps search adapter failures to search_failed and forwards results", async () => {
  const ok = await selectForAnswer(
    unusedClient,
    { question: "housing costs", language: "de" },
    async () => [dossier("42", above)],
  );
  assert.equal(ok.kind, "selected");
  if (ok.kind === "selected") {
    assert.deepEqual(
      ok.dossiers.map((item) => item.apiId),
      ["42"],
    );
  }

  const failed = await selectForAnswer(
    unusedClient,
    { question: "housing costs", language: "de" },
    async () => {
      throw new Error("embedding backend down");
    },
  );
  assert.equal(failed.kind, "error");
  if (failed.kind === "error") {
    assert.equal(failed.code, "search_failed");
  }
});
