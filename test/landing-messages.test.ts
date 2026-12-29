import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ERROR_CODES,
  FOLLOW_UP_ERROR_CODES,
  isLocale,
  VERIFICATION_ERROR_CODES,
} from "../src/i18n/types.js";
import {
  format,
  formatDailyQuota,
  formatDate,
  plural,
} from "../src/i18n/format.js";
import { READER_RATE_LIMIT_REASONS } from "../src/reader/access-policy.js";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const catalogDir = join(process.cwd(), "src", "i18n", "dictionaries");

const read = (language: "en" | "de"): Json =>
  JSON.parse(
    readFileSync(join(catalogDir, `${language}.json`), "utf8"),
  ) as Json;

const leaves = (value: Json, prefix = "", out = new Map<string, Json>()) => {
  if (Array.isArray(value) || value === null || typeof value !== "object") {
    out.set(prefix, value);
    return out;
  }
  for (const [key, child] of Object.entries(value))
    leaves(child, prefix ? `${prefix}.${key}` : key, out);
  return out;
};

const kind = (value: Json) =>
  Array.isArray(value)
    ? `array:${value.length}`
    : value === null
      ? "null"
      : typeof value;

const placeholders = (value: string) =>
  [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

test("English and German catalogs carry the same keys and value shapes", () => {
  const en = leaves(read("en"));
  const de = leaves(read("de"));
  assert.deepEqual([...en.keys()].sort(), [...de.keys()].sort());
  for (const [path, value] of en) {
    assert.equal(kind(de.get(path) as Json), kind(value), path);
  }
});

test("interpolation placeholders match across languages", () => {
  const en = leaves(read("en"));
  const de = leaves(read("de"));
  for (const [path, value] of en) {
    if (typeof value !== "string") continue;
    const other = de.get(path);
    assert.equal(typeof other, "string", path);
    assert.deepEqual(placeholders(other as string), placeholders(value), path);
  }
});

test("every error code has copy in both catalogs", () => {
  for (const language of ["en", "de"] as const) {
    const catalog = read(language) as unknown as {
      landing: { errors: Record<string, string> };
      ask: { followUp: { errors: Record<string, string> } };
      verification: { errors: Record<string, string> };
    };
    assert.deepEqual(
      Object.keys(catalog.landing.errors).sort(),
      [...ERROR_CODES].sort(),
      language,
    );
    for (const [code, copy] of Object.entries(catalog.landing.errors)) {
      assert.ok(copy.length > 0, `${language}.landing.${code}`);
    }
    assert.deepEqual(
      Object.keys(catalog.ask.followUp.errors).sort(),
      [...FOLLOW_UP_ERROR_CODES].sort(),
      language,
    );
    for (const [code, copy] of Object.entries(catalog.ask.followUp.errors)) {
      assert.ok(copy.length > 0, `${language}.ask.followUp.${code}`);
    }
    assert.deepEqual(
      Object.keys(catalog.verification.errors).sort(),
      [...VERIFICATION_ERROR_CODES].sort(),
      language,
    );
    for (const [code, copy] of Object.entries(catalog.verification.errors)) {
      assert.ok(copy.length > 0, `${language}.verification.errors.${code}`);
    }
  }
});

test("catalog leaves are strings or string arrays", () => {
  for (const language of ["en", "de"] as const) {
    for (const [path, value] of leaves(read(language))) {
      assert.ok(
        typeof value === "string" ||
          (Array.isArray(value) &&
            value.every((item) => typeof item === "string")),
        `${language}.${path}`,
      );
    }
  }
});

test("plural copy interpolates the count with Intl.PluralRules", () => {
  const en = read("en") as unknown as {
    ask: { answering: { one: string; other: string } };
  };
  const de = read("de") as unknown as typeof en;

  assert.equal(plural("en", 1, en.ask.answering), "1 proceeding");
  assert.equal(plural("en", 10, en.ask.answering), "10 proceedings");
  assert.equal(plural("de", 1, de.ask.answering), "1 Vorgang");
  assert.equal(plural("de", 3, de.ask.answering), "3 Vorgänge");
});

test("dates use Intl and pass unparseable values through unchanged", () => {
  assert.equal(formatDate("not a date", "en"), "not a date");
  assert.match(formatDate("2026-11-05T12:00:00.000Z", "en"), /2026/);
  assert.match(formatDate("2026-11-05T12:00:00.000Z", "de"), /2026/);
});

test("format interpolates named placeholders and locales are typed", () => {
  assert.equal(
    format("Arrival {arrival} · {duration} stay", {
      arrival: "10:00",
      duration: 2,
    }),
    "Arrival 10:00 · 2 stay",
  );
  assert.equal(format("No variables"), "No variables");
  assert.equal(isLocale("en"), true);
  assert.equal(isLocale("de"), true);
  assert.equal(isLocale("fr"), false);
  assert.equal(isLocale(undefined), false);
});

test("rate-limit and pause copy avoids preview-only wording, global disclosure, and numeric limit disclosure", () => {
  const paths = [
    "landing.errors.rate_limited",
    "landing.errors.service_paused",
    "landing.errors.verification_required",
    "landing.errors.verification_failed",
    "landing.errors.verification_expired",
    "landing.errors.verification_unavailable",
    "ask.rateLimited",
    "ask.servicePaused",
    "ask.followUp.errors.rate_limited",
    "ask.followUp.errors.service_paused",
    "access.errors.service_paused",
    "verification.noJs",
    ...VERIFICATION_ERROR_CODES.map((code) => `verification.errors.${code}`),
    ...READER_RATE_LIMIT_REASONS.map((reason) => `quota.rateLimits.${reason}`),
  ];
  for (const language of ["en", "de"] as const) {
    const catalog = read(language) as unknown as {
      quota: {
        rateLimits: Record<string, string>;
        remaining: { one: string; other: string };
      };
    };
    assert.deepEqual(
      Object.keys(catalog.quota.rateLimits).sort(),
      [...READER_RATE_LIMIT_REASONS].sort(),
      `${language}.quota.rateLimits`,
    );
    const map = leaves(read(language));
    for (const path of paths) {
      const value = map.get(path);
      assert.equal(typeof value, "string", `${language}.${path}`);
      assert.ok((value as string).length > 0, `${language}.${path}`);
      assert.doesNotMatch(
        value as string,
        /preview|vorschau|global/i,
        `${language}.${path}`,
      );
      assert.doesNotMatch(value as string, /\d|\{\w+\}/, `${language}.${path}`);
    }
  }
});

test("formatDailyQuota pluralizes remaining personal daily allowance in EN and DE", () => {
  const en = read("en") as unknown as {
    quota: { remaining: { one: string; other: string } };
  };
  const de = read("de") as unknown as typeof en;

  assert.equal(
    formatDailyQuota("en", { remaining: 18, limit: 20 }, en.quota),
    "18 of 20 questions left today",
  );
  assert.equal(
    formatDailyQuota("en", { remaining: 1, limit: 20 }, en.quota),
    "1 question of 20 left today",
  );
  assert.equal(
    formatDailyQuota("en", { remaining: 0, limit: 20 }, en.quota),
    "0 of 20 questions left today",
  );
  assert.equal(
    formatDailyQuota("de", { remaining: 18, limit: 20 }, de.quota),
    "Noch 18 von 20 Fragen heute",
  );
  assert.equal(
    formatDailyQuota("de", { remaining: 1, limit: 20 }, de.quota),
    "Noch 1 Frage von 20 heute",
  );
  assert.equal(
    formatDailyQuota("de", { remaining: 0, limit: 20 }, de.quota),
    "Noch 0 von 20 Fragen heute",
  );
});
