import { buildDocumentChunks, ensureDocumentChunks } from "./chunks";
import { resolveDocumentCitation } from "./citation";
import type { PrismaClient } from "../../generated/prisma/client";
import {
  runJobs,
  runNextJob,
  type ClaimedJob,
  PermanentJobError,
} from "../../jobs/index";
import {
  DOCUMENT_CHUNK_BATCH_SIZE,
  DOCUMENT_DRAIN_CONCURRENCY,
  DOCUMENT_MEMORY_BUDGET_BYTES,
  PROCESS_DOCUMENT,
} from "../constants";
import {
  enqueueDocumentEmbeddings,
  enqueueDocumentProcessing,
  raiseDocumentJob,
} from "../jobs/queue";
import { documentJobKey, documentProcessingPayload } from "../jobs/identity";
import {
  archiveLegacyVariant,
  hashPdfBytes,
  uploadVariantPdf,
  type PutDocumentPdf,
} from "./object-store";
import {
  createPymupdfWorker,
  fetchDocumentPdf,
  isPermanentFetchFailure,
  pymupdfExtractor,
  type PageExtractor,
} from "./pdf";
import { detectDocumentSections, ensureDocumentSections } from "./sections";
import {
  findDocumentContentByHash,
  findDocumentReferenceById,
  latestDocumentContent,
  latestStepDiscovery,
  listDocumentChunks,
  listDocumentPages,
  listDocumentSections,
  promoteDocumentVariant,
  setDocumentRequestedUrl,
  storeDocumentVariant,
} from "../db/index";

// PDF processing is downstream of DIP collection and never part of it: the
// document job fetches bytes, caches a content variant, extracts page text and
// hands embedding to durable per-passage jobs. A failure here leaves the source
// reference, its metadata and its original link intact and never holds an
// endpoint checkpoint open.
//
// shortcut: permanent-looking failures (missing url, unreadable PDF) use the
// full bounded retry budget. A 404/410 or an oversized PDF exhausts at once.

// Bounds concurrent in-flight PDF memory so high concurrency on normal small
// Drucksachen cannot stack two large PDFs past the 2 GB cron plan ceiling.
// A PDF larger than the budget waits until all active work drains and runs solo.
class ByteBudgetGate {
  private used = 0;
  private waiters: { need: number; resolve: () => void }[] = [];

  constructor(private readonly budget: number) {}

  async acquire(bytes: number): Promise<() => void> {
    const cost = Math.max(1, bytes);
    const fits = () => this.used === 0 || this.used + cost <= this.budget;
    if (!fits()) {
      await new Promise<void>((resolve) => {
        this.waiters.push({ need: cost, resolve });
      });
    }
    this.used += cost;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used = Math.max(0, this.used - cost);
      this.wake();
    };
  }

  private wake() {
    while (this.waiters.length) {
      const next = this.waiters[0]!;
      if (this.used === 0 || this.used + next.need <= this.budget) {
        this.waiters.shift();
        next.resolve();
      } else {
        break;
      }
    }
  }
}

type ProcessDocumentOptions = {
  fetchPdf?: typeof fetchDocumentPdf;
  extract?: PageExtractor;
  putPdf?: PutDocumentPdf;
  jobId?: string;
  onExhausted?: (job: ClaimedJob, error: Error) => void;
};

export async function processNextDocument(
  prisma: PrismaClient,
  workerId: string,
  options: ProcessDocumentOptions = {},
) {
  return runNextJob(
    prisma,
    workerId,
    { operation: PROCESS_DOCUMENT, jobId: options.jobId },
    (job) => processDocumentJob(prisma, job, options),
    {
      failureMessage: "Document processing failed",
      onExhausted: options.onExhausted,
    },
  );
}

// Concurrent document drain: one stale-lease recovery pass, batch claiming, a
// persistent warm PyMuPDF worker (eliminating per-PDF Python startup), and a
// memory budget gate so small PDFs run concurrently while giant PDFs run solo.
export async function drainDocuments(
  prisma: PrismaClient,
  workerId: string,
  options: ProcessDocumentOptions & {
    limit: number;
    concurrency?: number;
    memoryBudgetBytes?: number;
  },
) {
  if (options.limit <= 0) return [];
  const worker = options.extract ? null : createPymupdfWorker();
  const gate = new ByteBudgetGate(
    options.memoryBudgetBytes ?? DOCUMENT_MEMORY_BUDGET_BYTES,
  );
  const runOptions: ProcessDocumentOptions = {
    ...options,
    extract: options.extract ?? worker!.extract,
  };
  try {
    return await runJobs(
      prisma,
      workerId,
      { operation: PROCESS_DOCUMENT, jobId: options.jobId },
      (job) => processDocumentJob(prisma, job, runOptions, gate),
      {
        limit: options.limit,
        concurrency: options.concurrency ?? DOCUMENT_DRAIN_CONCURRENCY,
        failureMessage: "Document processing failed",
        onExhausted: options.onExhausted,
      },
    );
  } finally {
    await worker?.close();
  }
}

async function processDocumentJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  options: ProcessDocumentOptions,
  gate?: ByteBudgetGate,
) {
  const payload = documentProcessingPayload.parse(job.payload);
  const electoralTerm = payload.electoralTerm ?? null;
  const referenceId = payload.referenceId;
  const pdfUrl = payload.pdfUrl;
  if (!pdfUrl) throw new Error("Document reference has no pdf_url");

  const fetched = await (options.fetchPdf ?? fetchDocumentPdf)(pdfUrl);
  if (!fetched.ok) {
    const reason = `Document fetch failed: ${fetched.reason}`;
    throw isPermanentFetchFailure(fetched.reason)
      ? new PermanentJobError(reason)
      : new Error(reason);
  }
  const byteSize = fetched.bytes.byteLength;
  const byteHash = hashPdfBytes(fetched.bytes);

  // Identical bytes are the same content variant: reuse the cached row and
  // skip extraction entirely. Changed bytes become a new retained variant.
  // Reverting to earlier bytes promotes that retained variant back to
  // latest; only the latest variant is searchable.
  let content = await findDocumentContentByHash(prisma, referenceId, byteHash);
  let reused = content !== null;
  let chunksForEnqueue: { pageNo: number; chunkNo: number }[] | null = null;

  if (!content) {
    const release = gate ? await gate.acquire(byteSize) : undefined;
    let pages: { page: number; text: string }[];
    let objectKey: string;
    try {
      const [extracted, uploaded] = await Promise.all([
        (options.extract ?? pymupdfExtractor)(fetched.bytes),
        uploadVariantPdf(referenceId, fetched.bytes, {
          byteHash,
          putPdf: options.putPdf,
        }),
      ]);
      pages = extracted;
      objectKey = uploaded.objectKey;
    } finally {
      release?.();
    }

    const pageInputs = pages.map((page) => ({
      pageNo: page.page,
      text: page.text,
    }));
    const builtChunks = await buildDocumentChunks(pageInputs);
    const detectedSections = detectDocumentSections(pageInputs);

    const stored = await storeDocumentVariant(prisma, {
      referenceId,
      byteHash,
      objectKey,
      byteSize,
      finalUrl: fetched.finalUrl,
      requestedUrl: pdfUrl,
      pages,
      chunks: builtChunks,
      sections: detectedSections,
      chunkBatchSize: DOCUMENT_CHUNK_BATCH_SIZE,
    });
    content = stored.content;
    reused = stored.reused;
    if (!reused) {
      chunksForEnqueue = builtChunks;
    }
  } else {
    const cached = content;
    // Rows written before the object-storage move, or left by an upload that
    // committed no key, still need their bytes archived.
    if (!cached.objectKey) {
      content =
        (await archiveLegacyVariant(prisma, cached, fetched.bytes, {
          putPdf: options.putPdf,
        })) ?? cached;
    }
    if (!cached.isLatest)
      content = await promoteDocumentVariant(prisma, referenceId, cached.id);
  }

  if (chunksForEnqueue === null) {
    const [existingChunks, existingSections] = await Promise.all([
      listDocumentChunks(prisma, content.id),
      listDocumentSections(prisma, content.id),
    ]);
    if (existingChunks.length && existingSections.length) {
      chunksForEnqueue = existingChunks;
    } else {
      const pageRows = await listDocumentPages(prisma, content.id);
      chunksForEnqueue = existingChunks.length
        ? existingChunks
        : await ensureDocumentChunks(prisma, content.id, pageRows);
      if (!existingSections.length)
        await ensureDocumentSections(prisma, content.id, pageRows);
    }
    if (content.requestedUrl !== pdfUrl)
      await setDocumentRequestedUrl(prisma, content.id, pdfUrl);
  }

  await enqueueDocumentEmbeddings(prisma, {
    runId: job.runId,
    itemIndex: job.itemIndex,
    electoralTerm,
    referenceId,
    variantNo: content.variantNo,
    chunks: chunksForEnqueue,
    priority: job.priority,
  });
  return { variantNo: content.variantNo, reused };
}

// On-demand request: stored metadata and the original link return immediately,
// so a slow or failed download never delays the caller. Unprocessed work is
// queued at high priority; an identical request raises the existing job rather
// than adding a second one.
export async function requestDocument(
  prisma: PrismaClient,
  referenceId: string,
) {
  const reference = await findDocumentReferenceById(prisma, referenceId);
  if (!reference) return null;
  const citation = resolveDocumentCitation(
    reference,
    await latestDocumentContent(prisma, referenceId),
  );
  const content = citation.status === "missing" ? null : citation.variant;
  const referenceIdentity = {
    referenceId,
    pdfUrl: reference.pdfUrl,
    documentDate: reference.documentDate,
  };
  const key = documentJobKey(referenceIdentity);
  let job = await prisma.processingJob.findUnique({
    where: { dedupeKey: key },
  });
  // A changed reference (new url or date) is a new revision with no job yet,
  // even when an earlier variant of the same document is already cached.
  const processed = content !== null && job?.status === "succeeded";
  if (!processed) {
    // Every stored citation came from a collection run. Without that encounter
    // there is no run to attach new work to; metadata still returns.
    const discovery = job
      ? null
      : await latestStepDiscovery(prisma, reference.stepApiId);
    if (!job && discovery) {
      await prisma.$transaction((tx) =>
        enqueueDocumentProcessing(tx, {
          runId: discovery.runId,
          itemIndex: null,
          electoralTerm: null,
          stepApiId: reference.stepApiId,
          ...referenceIdentity,
        }),
      );
    }
    job = (await raiseDocumentJob(prisma, referenceIdentity)) ?? job;
  }
  return {
    eligibility: citation.eligibility,
    reference: {
      referenceId,
      stepApiId: reference.stepApiId,
      proceedingApiId: reference.proceedingApiId,
      documentNumber: reference.documentNumber,
      documentDate: reference.documentDate,
      pdfUrl: reference.pdfUrl,
    },
    processed,
    variant:
      processed && content
        ? {
            variantNo: content.variantNo,
            pageCount: content.pageCount,
            byteHash: content.byteHash,
            fetchedAt: content.fetchedAt,
            sourceUrl: content.sourceUrl,
          }
        : null,
    job: job
      ? { id: job.id, status: job.status, priority: job.priority }
      : null,
  };
}
