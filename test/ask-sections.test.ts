import assert from "node:assert/strict";
import { test } from "node:test";
import type { Dossier } from "../src/dip/explain/types.js";
import { mapConcurrent, toSectionInputs } from "../src/reader/ask.js";

const dossier = {
  apiId: "1",
  title: "Proceeding 1",
  type: "Gesetzgebung",
  deliberationState: "Überwiesen",
  lastActivity: "2026-11-05",
  steps: [],
  evidence: [],
  hasDocumentReference: false,
  hasPageEvidence: false,
} as unknown as Dossier;

test("a failed brief becomes a generation_failed section, not a dropped one", () => {
  const sections = toSectionInputs(
    [{ dossier, brief: null, failure: "generation_failed" }],
    "en",
  );
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.reason, "generation_failed");
  assert.equal(sections[0]?.proceeding.apiId, "1");
});

test("a provider rate limit keeps the section as busy, not failed", () => {
  const [section] = toSectionInputs(
    [{ dossier, brief: null, failure: "provider_busy" }],
    "en",
  );
  assert.equal(section?.reason, "provider_busy");
});

test("briefs run a few at a time and keep their order", async () => {
  let inFlight = 0;
  let peak = 0;
  const result = await mapConcurrent([1, 2, 3, 4, 5], 2, async (value) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    return value * 2;
  });
  assert.equal(peak, 2);
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
});
