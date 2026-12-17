import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AnswerConfidence,
  Claim,
  ProceedingBrief,
} from "../src/dip/explain/index.js";
import { readerAnswer } from "../src/reader/answer.js";
import { withAnswerSummary } from "../src/reader/answer-summary.js";
import {
  groupedAnswer,
  type ReaderProceeding,
  type ReaderSectionInput,
} from "../src/reader/grouped.js";

const claim = (text: string, url: string): Claim => ({
  text,
  quote: text,
  citation: { kind: "step", stepId: url, url },
});

const brief = (
  apiId: string,
  answer: Claim[],
  status: AnswerConfidence = "supported",
): ProceedingBrief => ({
  proceedingApiId: apiId,
  question: "housing costs",
  language: "en",
  answerConfidence: status,
  retrievalRelevance: 0.9,
  missing: [],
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

const section = (
  apiId: string,
  source: ProceedingBrief,
): ReaderSectionInput => ({
  proceeding: proceeding(apiId),
  reason: "answered",
  brief: source,
});

test("one supported brief produces one supported section", () => {
  const answer = groupedAnswer(
    "en",
    [section("1", brief("1", [claim("Rent support rose.", "step:1")]))],
    1,
  );
  assert.equal(answer.status, "supported");
  assert.equal(answer.limitation, null);
  assert.equal(answer.sections.length, 1);
  const [first] = answer.sections;
  assert.equal(first?.proceeding.apiId, "1");
  assert.equal(first?.reason, "answered");
  assert.deepEqual(first?.answer.shortAnswer, [
    {
      text: "Rent support rose.",
      citation: { kind: "step", label: "Proceeding step", url: "step:1" },
    },
  ]);
});

test("a partial section makes the grouped answer partial", () => {
  const answer = groupedAnswer(
    "en",
    [
      section("1", brief("1", [claim("Rent support rose.", "step:1")])),
      section(
        "2",
        brief("2", [claim("Housing costs fell.", "step:2")], "partial"),
      ),
    ],
    2,
  );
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

test("a source both proceedings cite stays under both sections", () => {
  const shared = claim("Both records cite this step.", "step:9");
  const answer = groupedAnswer(
    "en",
    [
      section("1", brief("1", [claim("First.", "step:1"), shared])),
      section("2", brief("2", [shared, claim("Second.", "step:2")])),
    ],
    2,
  );
  const urls = answer.sections.map((item) =>
    (item.answer.shortAnswer ?? []).map((entry) => entry.citation.url),
  );
  assert.deepEqual(urls, [
    ["step:1", "step:9"],
    ["step:9", "step:2"],
  ]);
});

test("distinct claims from one source stay together inside a section", () => {
  // A page can state several relevant facts; only a repeat inside one brief is
  // dropped.
  const answer = groupedAnswer(
    "en",
    [
      section(
        "1",
        brief("1", [
          claim("Rent support rose.", "step:9"),
          claim("Rent support fell again.", "step:9"),
        ]),
      ),
    ],
    1,
  );
  assert.deepEqual(
    answer.sections[0]?.answer.shortAnswer?.map((entry) => entry.text),
    ["Rent support rose.", "Rent support fell again."],
  );
});

test("no sections abstain with the existing limitation copy", () => {
  assert.deepEqual(groupedAnswer("de", [], 0), {
    language: "de",
    status: "abstain",
    matched: 0,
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
    const answer = groupedAnswer(language, [section("1", source)], 1);
    assert.deepEqual(answer.sections[0]?.answer, readerAnswer(source));
  }
});

test("a supported brief with a non-answered section reason makes overall status partial", () => {
  const answer = groupedAnswer(
    "en",
    [
      {
        proceeding: proceeding("1"),
        reason: "unprocessed_document",
        brief: brief("1", [claim("Rent support rose.", "step:1")]),
      },
    ],
    1,
  );
  assert.equal(answer.status, "partial");
  assert.ok(answer.limitation);
});

test("withAnswerSummary deduplicates citedSources across sections and orders documents before steps", () => {
  const docPage = (text: string, page: number): Claim => ({
    text,
    quote: text,
    citation: {
      kind: "page",
      stepId: "701888",
      referenceId: "291709",
      page,
      url: `/source/document/291709?page=${page}&step=701888`,
    },
  });
  const sharedStep = claim("Shared step.", "/source/step/701888");
  const answer = withAnswerSummary(
    groupedAnswer(
      "en",
      [
        section("1", brief("1", [sharedStep, docPage("First doc fact.", 5)])),
        section(
          "2",
          brief("2", [
            sharedStep,
            docPage("Same doc page fact.", 5),
            docPage("Another page.", 1),
          ]),
        ),
      ],
      2,
    ),
    null,
  );

  assert.deepEqual(answer.citedSources, [
    {
      kind: "document",
      label: "Gesetzgebung, p. 5",
      url: "/source/document/291709?page=5&step=701888",
    },
    {
      kind: "document",
      label: "Gesetzgebung, p. 1",
      url: "/source/document/291709?page=1&step=701888",
    },
    {
      kind: "step",
      label: "Proceeding step",
      url: "/source/step/701888",
    },
  ]);
  assert.equal(answer.summary?.fallback, true);
  assert.equal(answer.summary?.points.length, 4);
});
