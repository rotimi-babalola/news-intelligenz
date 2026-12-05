import assert from "node:assert/strict";
import { test } from "node:test";
import type { buildBrief } from "../src/dip/explain/brief.js";
import type { Claim } from "../src/dip/explain/types.js";
import {
  groupedAnswer,
  type ReaderSectionInput,
} from "../src/reader/grouped.js";
import {
  sectionReason,
  type ReasonInput,
  type SectionReason,
} from "../src/reader/reason.js";

type Brief = ReturnType<typeof buildBrief>;

const claim = (text: string, url: string): Claim => ({
  text,
  quote: text,
  citation: { kind: "step", stepId: url, url },
});

const brief = (apiId: string, answer: Claim[], partial = false): Brief => ({
  proceedingApiId: apiId,
  question: "housing costs",
  language: "en",
  answerConfidence: partial ? "partial" : "supported",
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
  qualification: partial ? "unused" : null,
});

const answered: ReasonInput = {
  confidence: "supported",
  claimCount: 1,
  missing: 0,
  hasDocumentReference: true,
  hasPageEvidence: true,
  stageClaimCount: 1,
  deliberationState: "Überwiesen",
};

test("an answered proceeding with a processed document is answered", () => {
  assert.equal(sectionReason(answered), "answered");
});

test("no surviving claim abstains regardless of every other gap", () => {
  assert.equal(
    sectionReason({
      ...answered,
      confidence: "abstain",
      claimCount: 0,
      hasPageEvidence: false,
      deliberationState: null,
      missing: 3,
    }),
    "abstain",
  );
});

test("an unprocessed document outranks every prose limitation", () => {
  assert.equal(
    sectionReason({
      ...answered,
      hasPageEvidence: false,
      deliberationState: null,
      stageClaimCount: 0,
      missing: 2,
    }),
    "unprocessed_document",
  );
});

test("a missing document reference is not an unprocessed document", () => {
  assert.equal(
    sectionReason({
      ...answered,
      hasDocumentReference: false,
      hasPageEvidence: false,
    }),
    "answered",
  );
});

test("an undocumented stage is named when the record and the brief both lack it", () => {
  assert.equal(
    sectionReason({
      ...answered,
      deliberationState: null,
      stageClaimCount: 0,
    }),
    "unknown_stage",
  );
});

test("a stage cited from step evidence counts even without deliberation state", () => {
  assert.equal(
    sectionReason({
      ...answered,
      deliberationState: null,
      stageClaimCount: 2,
    }),
    "answered",
  );
});

test("missing facts outrank a generic partial answer", () => {
  assert.equal(
    sectionReason({ ...answered, confidence: "partial", missing: 1 }),
    "missing_fact",
  );
});

test("a partial answer without named gaps stays partial", () => {
  assert.equal(
    sectionReason({ ...answered, confidence: "partial" }),
    "partial",
  );
});

const section = (
  apiId: string,
  source: Brief,
  reason: Exclude<
    SectionReason,
    "generation_failed" | "provider_busy"
  > = "answered",
): ReaderSectionInput => ({
  proceeding: {
    apiId,
    title: `Proceeding ${apiId}`,
    type: "Gesetzgebung",
    deliberationState: "Überwiesen",
    lastActivity: "2026-11-05",
  },
  reason,
  brief: source,
});

test("a matched proceeding with no claims keeps its section and reason", () => {
  const answer = groupedAnswer(
    "en",
    [section("2", brief("2", []), "abstain")],
    1,
  );
  assert.equal(answer.sections.length, 1);
  assert.equal(answer.sections[0]?.reason, "abstain");
  assert.equal(answer.sections[0]?.answer.shortAnswer, undefined);
});

test("an empty section makes the grouped answer partial, not supported", () => {
  const answer = groupedAnswer(
    "en",
    [
      section("1", brief("1", [claim("Rent support rose.", "step:1")])),
      section("2", brief("2", [], true), "abstain"),
    ],
    2,
  );
  assert.equal(answer.status, "partial");
});

test("the matched count travels with the answer", () => {
  const answer = groupedAnswer(
    "en",
    [section("1", brief("1", [claim("Rent support rose.", "step:1")]))],
    5,
  );
  assert.equal(answer.matched, 5);
  assert.equal(answer.sections.length, 1);
});

test("a section whose brief failed keeps its place and says why", () => {
  const answer = groupedAnswer(
    "en",
    [
      section("1", brief("1", [claim("Rent support rose.", "step:1")])),
      {
        proceeding: {
          apiId: "2",
          title: "Proceeding 2",
          type: "Gesetzgebung",
          deliberationState: "Überwiesen",
          lastActivity: "2026-11-05",
        },
        reason: "generation_failed",
      },
    ],
    2,
  );
  assert.equal(answer.sections.length, 2);
  assert.equal(answer.sections[1]?.reason, "generation_failed");
  assert.equal(answer.sections[1]?.answer.status, "abstain");
  assert.equal(answer.status, "partial");
});
