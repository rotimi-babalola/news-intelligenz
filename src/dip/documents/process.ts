import { ensureDocumentChunks } from "./chunks";
import { resolveDocumentCitation } from "./citation";
import type { PrismaClient } from "../../generated/prisma/client";
import {
  runNextJob,
  type ClaimedJob,
  PermanentJobError,
} from "../../jobs/index";
import { PROCESS_DOCUMENT } from "../constants";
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
  fetchDocumentPdf,
  isPermanentFetchFailure,
  pymupdfExtractor,
  type PageExtractor,
} from "./pdf";
import { ensureDocumentSections } from "./sections";
import {
  findDocumentContentByHash,
  findDocumentReferenceById,
  latestDocumentContent,
  latestStepDiscovery,
  listDocumentPages,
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

async function processDocumentJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  options: ProcessDocumentOptions,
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
  const byteHash = hashPdfBytes(fetched.bytes);

  // Identical bytes are the same content variant: reuse the cached row and
  // skip extraction entirely. Changed bytes become a new retained variant.
  // Reverting to earlier bytes promotes that retained variant back to
  // latest; only the latest variant is searchable.
  let content = await findDocumentContentByHash(prisma, referenceId, byteHash);
  let reused = content !== null;
  if (!content) {
    const pages = await (options.extract ?? pymupdfExtractor)(fetched.bytes);
    const { objectKey } = await uploadVariantPdf(referenceId, fetched.bytes, {
      byteHash,
      putPdf: options.putPdf,
    });
    const stored = await storeDocumentVariant(prisma, {
      referenceId,
      byteHash,
      objectKey,
      byteSize: fetched.bytes.byteLength,
      finalUrl: fetched.finalUrl,
      pages,
    });
    content = stored.content;
    reused = stored.reused;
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
  const pageRows = await listDocumentPages(prisma, content.id);
  const chunks = await ensureDocumentChunks(prisma, content.id, pageRows);
  await ensureDocumentSections(prisma, content.id, pageRows);
  await setDocumentRequestedUrl(prisma, content.id, pdfUrl);
  await enqueueDocumentEmbeddings(prisma, {
    runId: job.runId,
    itemIndex: job.itemIndex,
    electoralTerm,
    referenceId,
    variantNo: content.variantNo,
    chunks,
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
