import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ERROR_CODES } from "../src/i18n/types.js";
import { format, formatDate, plural } from "../src/i18n/format.js";
import { isLocale } from "../src/i18n/types.js";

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
    if (path === "landing.recordNote") continue;
    assert.equal(kind(de.get(path) as Json), kind(value), path);
  }
});

test("German has no record note, matching the English-only dialog note", () => {
  const de = read("de") as unknown as {
    landing: { recordNote: Json };
  };
  assert.equal(de.landing.recordNote, null);
});

test("interpolation placeholders match across languages", () => {
  const en = leaves(read("en"));
  const de = leaves(read("de"));
  for (const [path, value] of en) {
    if (typeof value !== "string" || path === "landing.recordNote") continue;
    const other = de.get(path);
    assert.equal(typeof other, "string", path);
    assert.deepEqual(placeholders(other as string), placeholders(value), path);
  }
});

test("every error code has copy in both catalogs", () => {
  for (const language of ["en", "de"] as const) {
    const catalog = read(language) as unknown as {
      landing: { errors: Record<string, string> };
    };
    assert.deepEqual(
      Object.keys(catalog.landing.errors).sort(),
      [...ERROR_CODES].sort(),
      language,
    );
    for (const [code, copy] of Object.entries(catalog.landing.errors)) {
      assert.ok(copy.length > 0, `${language}.${code}`);
    }
  }
});

test("catalog leaves are strings, arrays or the English-only null note", () => {
  for (const language of ["en", "de"] as const) {
    for (const [path, value] of leaves(read(language))) {
      if (path === "landing.recordNote") continue;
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
    landing: {
      chooseStatus: { one: string; other: string };
      command: { count: { one: string; other: string } };
    };
  };
  const de = read("de") as unknown as typeof en;

  assert.equal(
    plural("en", 1, en.landing.chooseStatus),
    "1 proceeding matches. Choose it.",
  );
  assert.equal(
    plural("en", 10, en.landing.chooseStatus),
    "10 proceedings match. Choose one.",
  );
  assert.equal(
    plural("de", 1, de.landing.chooseStatus),
    "1 Vorgang passt. Wählen Sie ihn aus.",
  );
  assert.equal(
    plural("de", 10, de.landing.chooseStatus),
    "10 Vorgänge passen. Wählen Sie einen aus.",
  );
  assert.equal(plural("en", 1, en.landing.command.count), "1 proceeding");
  assert.equal(plural("de", 3, de.landing.command.count), "3 Vorgänge");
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
