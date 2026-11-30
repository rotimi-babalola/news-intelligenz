import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatCollectionStatus,
  type CollectionStatus,
} from "../src/operations/status.js";

const status: CollectionStatus = {
  newsRuns: 2,
  dipRuns: 1,
  publications: 3,
  newsJobs: { pending: 1, retrying: 0, exhausted: 1 },
  dipJobs: { pending: 0, retrying: 1, exhausted: 0 },
  checkpoints: [
    {
      endpoint: "/vorgang",
      electoralTerm: 21,
      updatedThrough: new Date("2026-11-20T00:00:00.000Z"),
    },
    { endpoint: "/vorgangsposition", electoralTerm: 21, updatedThrough: null },
  ],
  gaps: [
    {
      runId: "run-gap",
      endpoint: "/vorgang",
      electoralTerm: 21,
      error: "HTTP 500",
      startedAt: new Date("2026-11-21T00:00:00.000Z"),
    },
  ],
  exhausted: [
    {
      id: "job-1",
      sourceKind: "news_feed",
      operation: "extract_text",
      attempts: 5,
      lastError: "timed out",
      runId: "run-1",
    },
  ],
};

test("collection status prints counts, checkpoints, gaps and exhausted jobs", () => {
  assert.equal(
    formatCollectionStatus(status),
    [
      "news: 2 runs, 3 publications",
      "dip: 1 runs",
      "news jobs: pending 1, retrying 0, exhausted 1",
      "dip jobs: pending 0, retrying 1, exhausted 0",
      "dip checkpoints: 2",
      "  /vorgang term 21: 2026-11-20T00:00:00.000Z",
      "  /vorgangsposition term 21: never",
      "dip gaps: 1",
      "  run-gap /vorgang term 21: HTTP 500 (2026-11-21T00:00:00.000Z)",
      "exhausted jobs: 1",
      "  job-1 news_feed extract_text attempts 5: timed out",
    ].join("\n"),
  );
});

test("collection status prints empty sections without throwing", () => {
  assert.equal(
    formatCollectionStatus({
      ...status,
      newsJobs: { pending: 0, retrying: 0, exhausted: 0 },
      dipJobs: { pending: 0, retrying: 0, exhausted: 0 },
      checkpoints: [],
      gaps: [],
      exhausted: [],
    }),
    [
      "news: 2 runs, 3 publications",
      "dip: 1 runs",
      "news jobs: pending 0, retrying 0, exhausted 0",
      "dip jobs: pending 0, retrying 0, exhausted 0",
      "dip checkpoints: 0",
      "dip gaps: 0",
      "exhausted jobs: 0",
    ].join("\n"),
  );
});
