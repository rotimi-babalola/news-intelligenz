import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { database } from "../src/db.js";
import { parseOptionalPositiveInt } from "../src/dip/collection/schedule.js";
import { drainDocuments } from "../src/dip/documents/process.js";
import { embeddingCost } from "../src/dip/search/embedding.js";
import { drainDipEmbeddings } from "../src/dip/jobs/embedding.js";

type DrainOutcome =
  | { status: "succeeded" | "stale"; jobId: string }
  | { status: "retrying"; jobId: string; error: string }
  | { status: "exhausted"; jobId: string; error: string; permanent: boolean };

function cap(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0)
    throw new Error(`${name} must be a non-negative integer`);
  return value;
}

// Formats non-permanent job failures grouped by (status, error) so Render cron
// logs surface the root cause (e.g. expired API key, upstream 5xx) directly
// without repeating identical messages across a batch.
export function formatDrainFailureLines(
  stage: "documents" | "embeddings",
  outcomes: readonly DrainOutcome[],
  maxLines = 20,
): string[] {
  const groups = new Map<
    string,
    {
      status: "retrying" | "exhausted";
      error: string;
      count: number;
      sampleJobId: string;
    }
  >();
  for (const outcome of outcomes) {
    if (outcome.status !== "retrying" && outcome.status !== "exhausted")
      continue;
    if (outcome.status === "exhausted" && outcome.permanent) continue;
    const key = `${outcome.status}\0${outcome.error}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count++;
    } else {
      groups.set(key, {
        status: outcome.status,
        error: outcome.error,
        count: 1,
        sampleJobId: outcome.jobId,
      });
    }
  }
  const entries = [...groups.values()];
  const lines = entries
    .slice(0, maxLines)
    .map(
      (entry) =>
        `[drain:${stage}] ${entry.status} x${entry.count} (job ${entry.sampleJobId}): ${entry.error}`,
    );
  if (entries.length > maxLines) {
    lines.push(
      `[drain:${stage}] ... and ${entries.length - maxLines} more distinct error(s)`,
    );
  }
  return lines;
}

async function main() {
  const documentCap = cap("DIP_DOCUMENT_DRAIN_CAP", 100);
  const embeddingCap = cap("DIP_EMBEDDING_DRAIN_CAP", 500);
  const documentConcurrency = parseOptionalPositiveInt(
    "DIP_DOCUMENT_DRAIN_CONCURRENCY",
    process.env.DIP_DOCUMENT_DRAIN_CONCURRENCY,
  );
  const embeddingConcurrency = parseOptionalPositiveInt(
    "DIP_EMBEDDING_DRAIN_CONCURRENCY",
    process.env.DIP_EMBEDDING_DRAIN_CONCURRENCY,
  );
  const embeddingBatchSize = parseOptionalPositiveInt(
    "DIP_EMBEDDING_BATCH_SIZE",
    process.env.DIP_EMBEDDING_BATCH_SIZE,
  );
  const prisma = database();
  try {
    const counts = {
      documents: 0,
      embeddings: 0,
      retrying: 0,
      exhausted: 0,
      permanent: 0,
    };
    const documents = await drainDocuments(prisma, "cron-drain-documents", {
      limit: documentCap,
      concurrency: documentConcurrency,
    });
    counts.documents = documents.length;
    for (const result of documents) {
      if (result.status === "retrying") counts.retrying++;
      if (result.status === "exhausted") {
        counts.exhausted++;
        if (result.permanent) counts.permanent++;
      }
    }
    const embeddings = await drainDipEmbeddings(
      prisma,
      "cron-drain-embeddings",
      {
        limit: embeddingCap,
        concurrency: embeddingConcurrency,
        batchSize: embeddingBatchSize,
        reindexOnly: process.env.DIP_EMBEDDING_REINDEX_ONLY === "1",
      },
    );
    counts.embeddings = embeddings.length;
    for (const result of embeddings) {
      if (result.status === "retrying") counts.retrying++;
      if (result.status === "exhausted") {
        counts.exhausted++;
        if (result.permanent) counts.permanent++;
      }
    }
    for (const line of [
      ...formatDrainFailureLines("documents", documents),
      ...formatDrainFailureLines("embeddings", embeddings),
    ]) {
      console.error(line);
    }
    console.log({ ...counts, ...embeddingCost() });
    // A source link that never existed is a record-level gap, not a pipeline
    // failure: it leaves the queue on the first attempt and must not fail the run.
    if (counts.retrying || counts.exhausted > counts.permanent)
      process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  await main();
}
