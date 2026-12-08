import type {
  ParliamentaryEntity,
  PrismaClient,
} from "../../generated/prisma/client";
import {
  runJobBatches,
  runJobs,
  runNextJob,
  type BatchJobSettlement,
  type ClaimedJob,
} from "../../jobs/index";
import { ensureDocumentChunks } from "../documents/chunks";
import {
  findDocumentChunk,
  findDocumentChunksByRef,
  findDocumentContent,
  findDocumentPage,
  findProceedingVersion,
  findProceedingVersions,
  findStepVersion,
  findStepVersions,
  saveDipEmbedding,
  saveDipEmbeddings,
  type DipEmbeddingInput,
} from "../db/index";
import {
  assertEmbedding,
  embedText,
  embedTexts,
  embeddingConfig,
} from "../search/embedding";
import {
  EMBED_DOCUMENT,
  EMBED_PROCEEDING,
  EMBED_STEP,
  EMBEDDING_BATCH_MAX_CHARS,
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_DRAIN_CONCURRENCY,
  EMBEDDING_OLLAMA_BATCH_SIZE,
  EMBEDDING_VOYAGE_BATCH_MAX_CHARS,
} from "../constants";
import { enqueueDocumentEmbeddings } from "./queue";
import { documentEmbeddingPayload, recordEmbeddingPayload } from "./identity";

type Embed = (text: string) => Promise<number[]>;
type EmbedBatch = (texts: string[]) => Promise<number[][]>;

type EmbeddingWorkerOptions = {
  embed?: Embed;
  embedBatch?: EmbedBatch;
  batchSize?: number;
  concurrency?: number;
  jobId?: string;
  operation?:
    typeof EMBED_PROCEEDING | typeof EMBED_STEP | typeof EMBED_DOCUMENT;
  reindexOnly?: boolean;
};

export async function processNextDipEmbedding(
  prisma: PrismaClient,
  workerId: string,
  options: EmbeddingWorkerOptions = {},
) {
  const config = embeddingConfig();
  return runNextJob(
    prisma,
    workerId,
    embeddingFilter(options, config),
    (job) => embedJob(prisma, job, options, config),
    { failureMessage: "DIP embedding failed" },
  );
}

// The drain's pass: one recovery, batch claiming, bulk DB reads/writes, and
// batched provider calls across concurrent worker slots. When a caller injects
// a single-text `embed` hook, fall back to sequential execution so per-call
// test hooks observe exact ordering. A retry still ends the pass without
// consuming retry budgets on unattempted siblings in the batch.
export async function drainDipEmbeddings(
  prisma: PrismaClient,
  workerId: string,
  options: EmbeddingWorkerOptions & { limit: number },
) {
  const config = embeddingConfig();
  if (options.embed && !options.embedBatch) {
    return runJobs(
      prisma,
      workerId,
      embeddingFilter(options, config),
      (job) => embedJob(prisma, job, options, config),
      {
        limit: options.limit,
        stopWhen: (outcome) => outcome.status === "retrying",
        failureMessage: "DIP embedding failed",
      },
    );
  }
  const defaultBatchSize =
    config.format === "ollama"
      ? EMBEDDING_OLLAMA_BATCH_SIZE
      : EMBEDDING_BATCH_SIZE;
  const defaultConcurrency =
    config.format === "ollama" ? 1 : EMBEDDING_DRAIN_CONCURRENCY;
  return runJobBatches(
    prisma,
    workerId,
    embeddingFilter(options, config),
    (jobs) => embedJobBatch(prisma, jobs, options, config),
    {
      limit: options.limit,
      batchSize: options.batchSize ?? defaultBatchSize,
      concurrency: options.concurrency ?? defaultConcurrency,
      stopWhen: (outcome) => outcome.status === "retrying",
      failureMessage: "DIP embedding failed",
    },
  );
}

function embeddingFilter(
  options: EmbeddingWorkerOptions,
  config: ReturnType<typeof embeddingConfig>,
) {
  return {
    operation: options.operation ?? [
      EMBED_PROCEEDING,
      EMBED_STEP,
      EMBED_DOCUMENT,
    ],
    jobId: options.jobId,
    payloadModel: config.indexId,
    includeModelLess: !options.reindexOnly,
  };
}

function recordEmbeddingText(
  sourceOperation: typeof EMBED_PROCEEDING | typeof EMBED_STEP,
  rawSnapshot: unknown,
): string {
  const snapshot = rawSnapshot as {
    title?: unknown;
    stepLabel?: unknown;
    metadata?: { abstract?: unknown };
  };
  if (typeof snapshot.title !== "string" || !snapshot.title.trim())
    throw new Error("DIP version has no title");
  if (
    sourceOperation === EMBED_STEP &&
    (typeof snapshot.stepLabel !== "string" || !snapshot.stepLabel.trim())
  )
    throw new Error("Step version has no label");
  const summary = snapshot.metadata?.abstract;
  return [
    snapshot.title,
    sourceOperation === EMBED_STEP ? snapshot.stepLabel : "",
    typeof summary === "string" ? summary : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

type PreparedEmbeddingJob = {
  job: ClaimedJob;
  text: string;
  target: Omit<
    DipEmbeddingInput,
    "model" | "documentInstruction" | "queryInstruction" | "embedding"
  >;
};

function splitByCharBudget<T extends { text: string }>(
  items: T[],
  maxChars: number,
): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  for (const item of items) {
    if (current.length && chars + item.text.length > maxChars) {
      groups.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += item.text.length;
  }
  if (current.length) groups.push(current);
  return groups;
}

async function embedJobBatch(
  prisma: PrismaClient,
  jobs: ClaimedJob[],
  options: EmbeddingWorkerOptions,
  config: ReturnType<typeof embeddingConfig>,
): Promise<BatchJobSettlement[]> {
  const settlements: BatchJobSettlement[] = [];
  const docChunkJobs: {
    job: ClaimedJob;
    referenceId: string;
    variantNo: number;
    pageNo: number;
    chunkNo: number;
  }[] = [];
  const legacyDocJobs: {
    job: ClaimedJob;
    referenceId: string;
    variantNo: number;
    pageNo: number;
    model?: string;
  }[] = [];
  const proceedingJobs: {
    job: ClaimedJob;
    apiId: string;
    versionNo: number;
  }[] = [];
  const stepJobs: {
    job: ClaimedJob;
    apiId: string;
    versionNo: number;
  }[] = [];

  for (const job of jobs) {
    try {
      if (job.operation === EMBED_DOCUMENT) {
        const payload = documentEmbeddingPayload.parse(job.payload);
        if (payload.chunkNo === undefined) {
          legacyDocJobs.push({
            job,
            referenceId: payload.referenceId,
            variantNo: payload.variantNo,
            pageNo: payload.pageNo,
            model: payload.model,
          });
        } else {
          docChunkJobs.push({
            job,
            referenceId: payload.referenceId,
            variantNo: payload.variantNo,
            pageNo: payload.pageNo,
            chunkNo: payload.chunkNo,
          });
        }
      } else if (job.operation === EMBED_PROCEEDING) {
        const payload = recordEmbeddingPayload.parse(job.payload);
        proceedingJobs.push({
          job,
          apiId: payload.apiId,
          versionNo: payload.versionNo,
        });
      } else if (job.operation === EMBED_STEP) {
        const payload = recordEmbeddingPayload.parse(job.payload);
        stepJobs.push({
          job,
          apiId: payload.apiId,
          versionNo: payload.versionNo,
        });
      } else {
        throw new Error("Unexpected DIP embedding operation");
      }
    } catch (error) {
      settlements.push({
        status: "failed",
        job,
        error:
          error instanceof Error ? error : new Error("DIP embedding failed"),
      });
    }
  }

  // Handle legacy page-only document jobs (hand off to passage jobs).
  for (const legacy of legacyDocJobs) {
    try {
      const content = await findDocumentContent(
        prisma,
        legacy.referenceId,
        legacy.variantNo,
      );
      if (!content)
        throw new Error("Document variant for embedding no longer exists");
      const page = await findDocumentPage(prisma, content.id, legacy.pageNo);
      if (!page)
        throw new Error("Document page for embedding no longer exists");
      const chunks = await ensureDocumentChunks(prisma, content.id, [page]);
      await enqueueDocumentEmbeddings(prisma, {
        runId: legacy.job.runId,
        itemIndex: legacy.job.itemIndex,
        electoralTerm: null,
        referenceId: legacy.referenceId,
        variantNo: legacy.variantNo,
        chunks: chunks.filter((item) => item.pageNo === page.pageNo),
        model: legacy.model,
        priority: legacy.job.priority,
      });
      settlements.push({ status: "succeeded", job: legacy.job });
    } catch (error) {
      settlements.push({
        status: "failed",
        job: legacy.job,
        error:
          error instanceof Error ? error : new Error("DIP embedding failed"),
      });
    }
  }

  // Batch-load all required source texts across all three entity types in parallel.
  const [docChunks, procVersions, stepVersions] = await Promise.all([
    docChunkJobs.length
      ? findDocumentChunksByRef(
          prisma,
          docChunkJobs.map((item) => ({
            referenceId: item.referenceId,
            variantNo: item.variantNo,
            pageNo: item.pageNo,
            chunkNo: item.chunkNo,
          })),
        )
      : Promise.resolve(
          new Map<string, { contentExists: boolean; text: string | null }>(),
        ),
    proceedingJobs.length
      ? findProceedingVersions(
          prisma,
          proceedingJobs.map((item) => ({
            proceedingApiId: item.apiId,
            versionNo: item.versionNo,
          })),
        )
      : Promise.resolve(new Map<string, { snapshot: unknown }>()),
    stepJobs.length
      ? findStepVersions(
          prisma,
          stepJobs.map((item) => ({
            stepApiId: item.apiId,
            versionNo: item.versionNo,
          })),
        )
      : Promise.resolve(new Map<string, { snapshot: unknown }>()),
  ]);

  const prepared: PreparedEmbeddingJob[] = [];

  for (const item of docChunkJobs) {
    const key = `${item.referenceId}\0${item.variantNo}\0${item.pageNo}\0${item.chunkNo}`;
    const found = docChunks.get(key);
    if (!found?.contentExists) {
      settlements.push({
        status: "failed",
        job: item.job,
        error: new Error("Document variant for embedding no longer exists"),
      });
      continue;
    }
    if (found.text === null) {
      settlements.push({
        status: "failed",
        job: item.job,
        error: new Error("Document chunk for embedding no longer exists"),
      });
      continue;
    }
    prepared.push({
      job: item.job,
      text: found.text,
      target: {
        sourceEntity: "dokument" as ParliamentaryEntity,
        apiId: item.referenceId,
        versionNo: item.variantNo,
        sourcePage: item.pageNo,
        sourceChunk: item.chunkNo,
      },
    });
  }

  for (const item of proceedingJobs) {
    const found = procVersions.get(`${item.apiId}\0${item.versionNo}`);
    if (!found) {
      settlements.push({
        status: "failed",
        job: item.job,
        error: new Error("DIP version for embedding no longer exists"),
      });
      continue;
    }
    try {
      prepared.push({
        job: item.job,
        text: recordEmbeddingText(EMBED_PROCEEDING, found.snapshot),
        target: {
          sourceEntity: "vorgang",
          apiId: item.apiId,
          versionNo: item.versionNo,
        },
      });
    } catch (error) {
      settlements.push({
        status: "failed",
        job: item.job,
        error:
          error instanceof Error ? error : new Error("DIP embedding failed"),
      });
    }
  }

  for (const item of stepJobs) {
    const found = stepVersions.get(`${item.apiId}\0${item.versionNo}`);
    if (!found) {
      settlements.push({
        status: "failed",
        job: item.job,
        error: new Error("DIP version for embedding no longer exists"),
      });
      continue;
    }
    try {
      prepared.push({
        job: item.job,
        text: recordEmbeddingText(EMBED_STEP, found.snapshot),
        target: {
          sourceEntity: "vorgangsposition",
          apiId: item.apiId,
          versionNo: item.versionNo,
        },
      });
    } catch (error) {
      settlements.push({
        status: "failed",
        job: item.job,
        error:
          error instanceof Error ? error : new Error("DIP embedding failed"),
      });
    }
  }

  if (!prepared.length) return settlements;

  const maxChars =
    config.format === "voyage"
      ? EMBEDDING_VOYAGE_BATCH_MAX_CHARS
      : EMBEDDING_BATCH_MAX_CHARS;
  const subBatches = splitByCharBudget(prepared, maxChars);
  const embedMany: EmbedBatch =
    options.embedBatch ?? ((texts) => embedTexts(texts, "document"));
  const toSave: DipEmbeddingInput[] = [];
  const succeededJobs: ClaimedJob[] = [];

  for (let i = 0; i < subBatches.length; i++) {
    const subBatch = subBatches[i]!;
    let vectors: number[][];
    try {
      vectors = await embedMany(subBatch.map((item) => item.text));
      if (vectors.length !== subBatch.length)
        throw new Error(
          `Provider returned ${vectors.length} embeddings for ${subBatch.length} inputs`,
        );
      for (const vector of vectors) assertEmbedding(vector);
    } catch (error) {
      const failure =
        error instanceof Error ? error : new Error("DIP embedding failed");
      const [first, ...rest] = subBatch;
      settlements.push({ status: "failed", job: first!.job, error: failure });
      for (const sibling of rest)
        settlements.push({ status: "release", job: sibling.job });
      for (let j = i + 1; j < subBatches.length; j++) {
        for (const unattempted of subBatches[j]!)
          settlements.push({ status: "release", job: unattempted.job });
      }
      break;
    }
    for (const [index, item] of subBatch.entries()) {
      toSave.push({
        ...item.target,
        model: config.indexId,
        documentInstruction: config.documentInstruction,
        queryInstruction: config.queryInstruction,
        embedding: vectors[index]!,
      });
      succeededJobs.push(item.job);
    }
  }

  if (toSave.length) {
    await saveDipEmbeddings(prisma, toSave);
    for (const job of succeededJobs)
      settlements.push({ status: "succeeded", job });
  }

  return settlements;
}

async function embedJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  options: EmbeddingWorkerOptions,
  config: ReturnType<typeof embeddingConfig>,
) {
  const sourceOperation = job.operation;
  if (sourceOperation === EMBED_DOCUMENT) {
    const payload = documentEmbeddingPayload.parse(job.payload);
    const content = await findDocumentContent(
      prisma,
      payload.referenceId,
      payload.variantNo,
    );
    if (!content)
      throw new Error("Document variant for embedding no longer exists");
    if (payload.chunkNo === undefined) {
      // Page jobs queued before chunking hand off to passage jobs.
      const page = await findDocumentPage(prisma, content.id, payload.pageNo);
      if (!page)
        throw new Error("Document page for embedding no longer exists");
      const chunks = await ensureDocumentChunks(prisma, content.id, [page]);
      await enqueueDocumentEmbeddings(prisma, {
        runId: job.runId,
        itemIndex: job.itemIndex,
        electoralTerm: null,
        referenceId: payload.referenceId,
        variantNo: payload.variantNo,
        chunks: chunks.filter((item) => item.pageNo === page.pageNo),
        model: payload.model,
        priority: job.priority,
      });
    } else {
      const chunk = await findDocumentChunk(
        prisma,
        content.id,
        payload.pageNo,
        payload.chunkNo,
      );
      if (!chunk)
        throw new Error("Document chunk for embedding no longer exists");
      const embedding = await (options.embed ?? embedText)(chunk.text);
      assertEmbedding(embedding);
      await saveDipEmbedding(prisma, {
        sourceEntity: "dokument",
        apiId: payload.referenceId,
        versionNo: payload.variantNo,
        sourcePage: chunk.pageNo,
        sourceChunk: chunk.chunkNo,
        model: config.indexId,
        documentInstruction: config.documentInstruction,
        queryInstruction: config.queryInstruction,
        embedding,
      });
    }
    return;
  }
  if (sourceOperation !== EMBED_PROCEEDING && sourceOperation !== EMBED_STEP)
    throw new Error("Unexpected DIP embedding operation");
  const payload = recordEmbeddingPayload.parse(job.payload);
  const versionNo = payload.versionNo;
  const version =
    sourceOperation === EMBED_PROCEEDING
      ? await findProceedingVersion(prisma, payload.apiId, versionNo)
      : await findStepVersion(prisma, payload.apiId, versionNo);
  if (!version) throw new Error("DIP version for embedding no longer exists");
  const text = recordEmbeddingText(sourceOperation, version.snapshot);
  const embedding = await (options.embed ?? embedText)(text);
  assertEmbedding(embedding);
  await saveDipEmbedding(prisma, {
    sourceEntity:
      sourceOperation === EMBED_PROCEEDING ? "vorgang" : "vorgangsposition",
    apiId: payload.apiId,
    versionNo,
    model: config.indexId,
    documentInstruction: config.documentInstruction,
    queryInstruction: config.queryInstruction,
    embedding,
  });
}
