import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deliberationStateLabel,
  isDeliberationStateTranslated,
  isProceedingTypeTranslated,
  proceedingTypeLabel,
  stepLabelText,
} from "../src/reader/dip-labels.js";

test("DIP record values read in English and stay untouched in German", () => {
  assert.equal(proceedingTypeLabel("Antrag", "en"), "Motion");
  assert.equal(proceedingTypeLabel("Antrag", "de"), "Antrag");
  assert.equal(
    deliberationStateLabel("Überwiesen", "en"),
    "Referred to committee",
  );
  assert.equal(deliberationStateLabel("Überwiesen", "de"), "Überwiesen");
  assert.equal(stepLabelText("1. Beratung", "en"), "First reading");
  assert.equal(stepLabelText("1. Beratung", "de"), "1. Beratung");
  assert.equal(
    stepLabelText("Empfehlungen der Ausschüsse", "en"),
    "Committee recommendations",
  );
});

test("an unmapped or missing DIP value is never invented", () => {
  assert.equal(proceedingTypeLabel("Unbekannt", "en"), "Unbekannt");
  assert.equal(deliberationStateLabel(null, "en"), null);
  assert.equal(stepLabelText("", "en"), "");
});

test("a stored German fallback is distinguishable from a translation", () => {
  assert.equal(isProceedingTypeTranslated("Antrag", "en"), true);
  assert.equal(isProceedingTypeTranslated("Unbekannt", "en"), false);
  assert.equal(isProceedingTypeTranslated("Antrag", "de"), false);
  assert.equal(isDeliberationStateTranslated("Überwiesen", "en"), true);
  assert.equal(isDeliberationStateTranslated("Unbekannt", "en"), false);
  assert.equal(isDeliberationStateTranslated(null, "en"), false);
});
