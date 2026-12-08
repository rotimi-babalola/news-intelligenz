import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDrainFailureLines } from "../scripts/drain-dip.js";

test("formatDrainFailureLines groups non-permanent failures and skips permanent exhaustions", () => {
  const lines = formatDrainFailureLines("embeddings", [
    { status: "succeeded", jobId: "job-ok" },
    { status: "stale", jobId: "job-stale" },
    {
      status: "exhausted",
      jobId: "job-perm",
      error: "Document fetch failed: HTTP 404",
      permanent: true,
    },
    {
      status: "retrying",
      jobId: "job-1",
      error:
        "Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)",
    },
    {
      status: "retrying",
      jobId: "job-2",
      error:
        "Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)",
    },
    {
      status: "exhausted",
      jobId: "job-3",
      error:
        "Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)",
      permanent: false,
    },
  ]);

  assert.deepEqual(lines, [
    "[drain:embeddings] retrying x2 (job job-1): Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)",
    "[drain:embeddings] exhausted x1 (job job-3): Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)",
  ]);
});

test("formatDrainFailureLines caps distinct error lines", () => {
  const lines = formatDrainFailureLines(
    "documents",
    [
      { status: "retrying", jobId: "job-1", error: "err-1" },
      { status: "retrying", jobId: "job-2", error: "err-2" },
      { status: "retrying", jobId: "job-3", error: "err-3" },
    ],
    2,
  );

  assert.deepEqual(lines, [
    "[drain:documents] retrying x1 (job job-1): err-1",
    "[drain:documents] retrying x1 (job job-2): err-2",
    "[drain:documents] ... and 1 more distinct error(s)",
  ]);
});
