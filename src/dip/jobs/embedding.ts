import type {
  ParliamentaryEntity,
  PrismaClient,
} from "../../generated/prisma/client";
import {
  runJobBatches,
  type BatchJobSettlement,
  type ClaimedJob,
} from "../../jobs/index";
import { ensureDocumentChunks } from "../documents/chunks";
import {
  findDocumentChunksByRef,
  findDocumentContent,
  findDocumentPage,
  findProceedingVersions,
  findStepVersions,
  saveDipEmbeddings,
  type DipEmbeddingInput,
} from "../db/index";
import {
  EmbeddingRequestError,
  assertEmbedding,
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
  const [outcome] = await runJobBatches(
    prisma,
    workerId,
    embeddingFilter(options, config),
    (jobs) => embedJobBatch(prisma, jobs, options, config),
    {
      limit: 1,
      batchSize: 1,
      concurrency: 1,
      failureMessage: "DIP embedding failed",
    },
  );
  return outcome ?? { status: "empty" as const };
}

// The drain's pass: one recovery, batch claiming, bulk DB reads/writes, and
// batched provider calls across concurrent worker slots. Single-text `embed`
// hooks adapt onto the same batch engine at batchSize=1, concurrency=1 so
// tests exercise the production path while preserving per-call ordering.
export async function drainDipEmbeddings(
  prisma: PrismaClient,
  workerId: string,
  options: EmbeddingWorkerOptions & { limit: number },
) {
  if (options.limit <= 0) return [];
  const config = embeddingConfig();
  const singleHook = Boolean(options.embed && !options.embedBatch);
  const defaultBatchSize = singleHook
    ? 1
    : config.format === "ollama"
      ? EMBEDDING_OLLAMA_BATCH_SIZE
      : EMBEDDING_BATCH_SIZE;
  const defaultConcurrency =
    singleHook || config.format === "ollama" ? 1 : EMBEDDING_DRAIN_CONCURRENCY;
  return runJobBatches(
    prisma,
    workerId,
    embeddingFilter(options, config),
    (jobs) => embedJobBatch(prisma, jobs, options, config),
    {
      limit: options.limit,
      batchSize: singleHook ? 1 : (options.batchSize ?? defaultBatchSize),
      concurrency: singleHook ? 1 : (options.concurrency ?? defaultConcurrency),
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

function resolveEmbedBatch(options: EmbeddingWorkerOptions): EmbedBatch {
  if (options.embedBatch) return options.embedBatch;
  const single = options.embed;
  if (single) {
    return async (texts) => {
      const vectors: number[][] = [];
      for (const text of texts) vectors.push(await single(text));
      return vectors;
    };
  }
  return (texts) => embedTexts(texts, "document");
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

type RecordJobSpec = {
  job: ClaimedJob;
  apiId: string;
  versionNo: number;
};

function prepareRecordJobs(
  jobs: RecordJobSpec[],
  versions: Map<string, { snapshot: unknown }>,
  operation: typeof EMBED_PROCEEDING | typeof EMBED_STEP,
  sourceEntity: Extract<ParliamentaryEntity, "vorgang" | "vorgangsposition">,
  prepared: PreparedEmbeddingJob[],
  settlements: BatchJobSettlement[],
) {
  for (const item of jobs) {
    const found = versions.get(`${item.apiId}\0${item.versionNo}`);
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
        text: recordEmbeddingText(operation, found.snapshot),
        target: {
          sourceEntity,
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
}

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

function isClientInputError(error: unknown): boolean {
  return (
    error instanceof EmbeddingRequestError &&
    (error.status === 400 || error.status === 413 || error.status === 422)
  );
}

// Executes one provider sub-batch. A per-input rejection (400/413/422) on a
// multi-item batch is bisected so a single bad input fails alone instead of
// blaming an innocent sibling at index 0. Auth failures (401/403), rate limits,
// and outage errors abort the remaining queue and release unattempted siblings
// without spending their retry budgets.
async function embedSubBatch(
  slice: PreparedEmbeddingJob[],
  embedMany: EmbedBatch,
  config: ReturnType<typeof embeddingConfig>,
  toSave: DipEmbeddingInput[],
  succeededJobs: ClaimedJob[],
  settlements: BatchJobSettlement[],
): Promise<{ aborted: boolean }> {
  let vectors: number[][];
  try {
    vectors = await embedMany(slice.map((item) => item.text));
    if (vectors.length !== slice.length)
      throw new Error(
        `Provider returned ${vectors.length} embeddings for ${slice.length} inputs`,
      );
    for (const vector of vectors) assertEmbedding(vector);
  } catch (error) {
    if (isClientInputError(error) && slice.length > 1) {
      const mid = Math.ceil(slice.length / 2);
      const left = await embedSubBatch(
        slice.slice(0, mid),
        embedMany,
        config,
        toSave,
        succeededJobs,
        settlements,
      );
      if (left.aborted) {
        for (const unattempted of slice.slice(mid))
          settlements.push({ status: "release", job: unattempted.job });
        return { aborted: true };
      }
      return embedSubBatch(
        slice.slice(mid),
        embedMany,
        config,
        toSave,
        succeededJobs,
        settlements,
      );
    }
    const failure =
      error instanceof Error ? error : new Error("DIP embedding failed");
    const [first, ...rest] = slice;
    settlements.push({ status: "failed", job: first!.job, error: failure });
    for (const sibling of rest)
      settlements.push({ status: "release", job: sibling.job });
    return { aborted: !isClientInputError(error) };
  }
  for (const [index, item] of slice.entries()) {
    toSave.push({
      ...item.target,
      model: config.indexId,
      documentInstruction: config.documentInstruction,
      queryInstruction: config.queryInstruction,
      embedding: vectors[index]!,
    });
    succeededJobs.push(item.job);
  }
  return { aborted: false };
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
  const proceedingJobs: RecordJobSpec[] = [];
  const stepJobs: RecordJobSpec[] = [];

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
        sourceEntity: "dokument",
        apiId: item.referenceId,
        versionNo: item.variantNo,
        sourcePage: item.pageNo,
        sourceChunk: item.chunkNo,
      },
    });
  }

  prepareRecordJobs(
    proceedingJobs,
    procVersions,
    EMBED_PROCEEDING,
    "vorgang",
    prepared,
    settlements,
  );
  prepareRecordJobs(
    stepJobs,
    stepVersions,
    EMBED_STEP,
    "vorgangsposition",
    prepared,
    settlements,
  );

  if (!prepared.length) return settlements;

  const maxChars =
    config.format === "voyage"
      ? EMBEDDING_VOYAGE_BATCH_MAX_CHARS
      : EMBEDDING_BATCH_MAX_CHARS;
  const subBatches = splitByCharBudget(prepared, maxChars);
  const embedMany = resolveEmbedBatch(options);
  const toSave: DipEmbeddingInput[] = [];
  const succeededJobs: ClaimedJob[] = [];

  for (let i = 0; i < subBatches.length; i++) {
    const { aborted } = await embedSubBatch(
      subBatches[i]!,
      embedMany,
      config,
      toSave,
      succeededJobs,
      settlements,
    );
    if (aborted) {
      for (let j = i + 1; j < subBatches.length; j++) {
        for (const unattempted of subBatches[j]!)
          settlements.push({ status: "release", job: unattempted.job });
      }
      break;
    }
  }

  if (toSave.length) {
    await saveDipEmbeddings(prisma, toSave);
    for (const job of succeededJobs)
      settlements.push({ status: "succeeded", job });
  }

  return settlements;
}
