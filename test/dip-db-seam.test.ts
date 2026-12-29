import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const DIP_TABLES = [
  "proceeding",
  "proceedingVersion",
  "proceedingStep",
  "proceedingStepVersion",
  "documentReference",
  "documentContent",
  "documentPage",
  "documentChunk",
  "documentSection",
  "dipCheckpoint",
  "dipEmbedding",
  "queryEmbedding",
  "proceedingBrief",
  "readerSummary",
  "parliamentaryDiscovery",
];

const DIRECT_TABLE_ACCESS = new RegExp(
  `\\b(?:prisma|tx|client)\\.(?:${DIP_TABLES.join("|")})\\.`,
  "g",
);

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "db") continue;
      results.push(...walkTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results;
}

test("all DIP table reads and writes go through src/dip/db/", () => {
  const dipRoot = join(process.cwd(), "src", "dip");
  const violations: string[] = [];
  for (const file of walkTsFiles(dipRoot)) {
    const source = readFileSync(file, "utf8");
    const matches = source.match(DIRECT_TABLE_ACCESS);
    if (matches) {
      violations.push(
        `${relative(process.cwd(), file)}: ${[...new Set(matches)].join(", ")}`,
      );
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found direct DIP Prisma calls outside src/dip/db/:\n${violations.join("\n")}`,
  );
});
