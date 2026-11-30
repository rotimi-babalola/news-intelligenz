import assert from "node:assert/strict";
import { test } from "node:test";
import type { buildBrief } from "../src/dip/explain/brief.js";
import type { AnswerConfidence, Claim } from "../src/dip/explain/types.js";
import { readerAnswer } from "../src/reader/answer.js";
import { groupedAnswer, type ReaderProceeding } from "../src/reader/grouped.js";

type Brief = ReturnType<typeof buildBrief>;

const claim = (text: string, url: string): Claim => ({
  text,
  quote: text,
  citation: { kind: "step", stepId: url, url },
});

const brief = (
  apiId: string,
  answer: Claim[],
  status: AnswerConfidence = "supported",
): Brief => ({
  proceedingApiId: apiId,
  question: "housing costs",
  language: "en",
  answerConfidence: status,
  retrievalRelevance: 0.9,
  claims: {
    answer,
    matter: [],
    stage: [],
    steps: [],
    documents: [],
    unresolved: [],
  },
  qualification: status === "supported" ? null : "unused",
});

const proceeding = (apiId: string): ReaderProceeding => ({
  apiId,
  title: `Proceeding ${apiId}`,
  type: "Gesetzgebung",
  deliberationState: "Überwiesen",
  lastActivity: "2026-11-05",
});

const section = (apiId: string, source: Brief) => ({
  proceeding: proceeding(apiId),
  brief: source,
});

test("one supported brief produces one supported section", () => {
  const answer = groupedAnswer("en", [
    section("1", brief("1", [claim("Rent support rose.", "step:1")])),
  ]);
  assert.equal(answer.status, "supported");
  assert.equal(answer.limitation, null);
  assert.equal(answer.sections.length, 1);
  const [first] = answer.sections;
  assert.equal(first?.proceeding.apiId, "1");
  assert.deepEqual(first?.answer.shortAnswer, [
    {
      text: "Rent support rose.",
      citation: { label: "Proceeding step", url: "step:1" },
    },
  ]);
});

test("a partial section makes the grouped answer partial", () => {
  const answer = groupedAnswer("en", [
    section("1", brief("1", [claim("Rent support rose.", "step:1")])),
    section(
      "2",
      brief("2", [claim("Housing costs fell.", "step:2")], "partial"),
    ),
  ]);
  assert.equal(answer.status, "partial");
  assert.equal(
    answer.limitation,
    "The stored evidence does not establish every part of the answer.",
  );
  assert.deepEqual(
    answer.sections.map((item) => item.answer.status),
    ["supported", "partial"],
  );
});

test("a cited step appears once across sections", () => {
  const shared = claim("Both records cite this step.", "step:9");
  const answer = groupedAnswer("en", [
    section("1", brief("1", [claim("First.", "step:1"), shared])),
    section("2", brief("2", [shared, claim("Second.", "step:2")])),
  ]);
  const urls = answer.sections.flatMap((item) =>
    (item.answer.shortAnswer ?? []).map((entry) => entry.citation.url),
  );
  assert.deepEqual(urls, ["step:1", "step:9", "step:2"]);
});

test("distinct claims from one source stay together inside a section", () => {
  // A page can state several relevant facts; only a repeat across sections is
  // dropped.
  const answer = groupedAnswer("en", [
    section(
      "1",
      brief("1", [
        claim("Rent support rose.", "step:9"),
        claim("Rent support fell again.", "step:9"),
      ]),
    ),
  ]);
  assert.deepEqual(
    answer.sections[0]?.answer.shortAnswer?.map((entry) => entry.text),
    ["Rent support rose.", "Rent support fell again."],
  );
});

test("a section emptied by deduplication is dropped", () => {
  const shared = claim("Both records cite this step.", "step:9");
  const answer = groupedAnswer("en", [
    section("1", brief("1", [shared])),
    section("2", brief("2", [shared])),
  ]);
  assert.deepEqual(
    answer.sections.map((item) => item.proceeding.apiId),
    ["1"],
  );
});

test("no sections abstain with the existing limitation copy", () => {
  assert.deepEqual(groupedAnswer("de", []), {
    language: "de",
    status: "abstain",
    sections: [],
    limitation: "Die gespeicherten Belege beantworten diese Frage nicht.",
  });
});

test("section claims are the mapped brief claims, never new prose", () => {
  for (const language of ["en", "de"] as const) {
    const source = {
      ...brief("1", [claim("Rent support rose.", "step:1")]),
      language,
    };
    const answer = groupedAnswer(language, [section("1", source)]);
    assert.deepEqual(answer.sections[0]?.answer, readerAnswer(source));
  }
});
