import type { PrismaClient } from "../../generated/prisma/client";
import { DOCUMENT_BACKFILL_BATCH_SIZE } from "../constants";
import {
  countDocumentReferences,
  documentJobsByKey,
  latestDocumentContents,
  latestStepDiscoveries,
  listLatestDocumentReferences,
} from "../db/index";
import { documentJobKey } from "../jobs/identity";
import { enqueueDocumentProcessingBatch } from "../jobs/queue";
import { isCurrentDocumentVariant } from "./citation";
import { classifyDocumentReference } from "./excerpts";
import { archiveLegacyVariant, type PutDocumentPdf } from "./object-store";
import { fetchDocumentPdf } from "./pdf";

// Rows written before the object-storage move keep their bytes, or at least
// their source url. Archive them in place and record the key. The object key
// is content-addressed, so a url whose bytes changed no longer matches the
// stored hash and must not be uploaded under that key.
type BackfillResult = {
  archived: number;
  skipped: number;
  failed: number;
};

export async function backfillDocumentObjects(
  prisma: PrismaClient,
  options: {
    batchSize?: number;
    dryRun?: boolean;
    putPdf?: PutDocumentPdf;
    fetchPdf?: typeof fetchDocumentPdf;
  } = {},
): Promise<BackfillResult> {
  const batchSize = options.batchSize ?? DOCUMENT_BACKFILL_BATCH_SIZE;
  const fetchPdf = options.fetchPdf ?? fetchDocumentPdf;
  const result: BackfillResult = { archived: 0, skipped: 0, failed: 0 };
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.documentContent.findMany({
      where: {
        OR: [{ objectKey: null }, { objectKey: "" }],
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: batchSize,
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1]!.id;
    for (const row of rows) {
      try {
        const bytes = row.bytes
          ? Buffer.from(row.bytes)
          : row.sourceUrl
            ? await fetchBytes(fetchPdf, row.sourceUrl)
            : null;
        if (!bytes) {
          result.skipped += 1;
          console.warn(`${row.id}: no stored bytes and no source url; skipped`);
          continue;
        }
        await archiveLegacyVariant(prisma, row, bytes, {
          putPdf: options.putPdf,
          dryRun: options.dryRun,
        });
        result.archived += 1;
      } catch (error) {
        result.failed += 1;
        console.error(
          `${row.id}: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }
    }
    if (rows.length < batchSize) break;
  }
  return result;
}

async function fetchBytes(
  fetchPdf: typeof fetchDocumentPdf,
  url: string,
): Promise<Buffer> {
  const fetched = await fetchPdf(url);
  if (!fetched.ok) throw new Error(`source fetch failed: ${fetched.reason}`);
  return fetched.bytes;
}

export type QueueUnprocessedDocumentsResult = {
  queued: number;
  current: number;
  existing: number;
  skipped: number;
};

export type QueueUnprocessedDocumentsProgress =
  QueueUnprocessedDocumentsResult & {
    scanned: number;
    total: number;
    cursor: string;
  };

// Background processing queues only references dated in the previous 14 days.
// This pass queues every older eligible reference that has no current processed
// variant; the drain worker, not this script, still does the fetching.
export async function queueUnprocessedDocuments(
  prisma: PrismaClient,
  options: {
    batchSize?: number;
    dryRun?: boolean;
    afterReferenceId?: string;
    onProgress?: (progress: QueueUnprocessedDocumentsProgress) => void;
  } = {},
): Promise<QueueUnprocessedDocumentsResult> {
  const batchSize = options.batchSize ?? DOCUMENT_BACKFILL_BATCH_SIZE;
  const total = await countDocumentReferences(prisma);
  let scanned = options.afterReferenceId
    ? await countDocumentReferences(prisma, {
        throughReferenceId: options.afterReferenceId,
      })
    : 0;
  const result: QueueUnprocessedDocumentsResult = {
    queued: 0,
    current: 0,
    existing: 0,
    skipped: 0,
  };
  let cursor = options.afterReferenceId;
  for (;;) {
    const references = await listLatestDocumentReferences(prisma, {
      afterReferenceId: cursor,
      take: batchSize,
    });
    if (!references.length) break;
    cursor = references.at(-1)!.referenceId;
    const requestedUrls = new Map(
      (
        await latestDocumentContents(
          prisma,
          references.map(({ referenceId }) => referenceId),
        )
      ).map((content) => [content.referenceId, content.requestedUrl]),
    );
    const jobKeys = new Set(
      (
        await documentJobsByKey(
          prisma,
          references.map((reference) =>
            documentJobKey({
              referenceId: reference.referenceId,
              pdfUrl: reference.pdfUrl,
              documentDate: reference.documentDate,
            }),
          ),
        )
      ).map((job) => job.dedupeKey),
    );
    const runIds = await latestStepDiscoveries(
      prisma,
      references.map(({ stepApiId }) => stepApiId),
    );
    const pending: {
      runId: string;
      stepApiId: string;
      referenceId: string;
      pdfUrl: string | null;
      documentDate: Date | null;
    }[] = [];
    for (const reference of references) {
      if (
        isCurrentDocumentVariant(
          requestedUrls.get(reference.referenceId) ?? null,
          reference.pdfUrl,
        )
      ) {
        result.current += 1;
        continue;
      }
      const identity = {
        referenceId: reference.referenceId,
        pdfUrl: reference.pdfUrl,
        documentDate: reference.documentDate,
      };
      if (jobKeys.has(documentJobKey(identity))) {
        result.existing += 1;
        continue;
      }
      if (
        classifyDocumentReference({
          institution: reference.step.institution,
          documentType: reference.step.documentType,
          documentNumber: reference.documentNumber,
          pdfUrl: reference.pdfUrl,
          metadata: reference.metadata,
        }).status !== "excerpt-eligible"
      ) {
        result.skipped += 1;
        continue;
      }
      const runId = runIds.get(reference.stepApiId);
      if (!runId) {
        result.skipped += 1;
        continue;
      }
      pending.push({
        runId,
        stepApiId: reference.stepApiId,
        ...identity,
      });
    }
    if (options.dryRun) {
      result.queued += pending.length;
    } else if (pending.length) {
      result.queued += (
        await enqueueDocumentProcessingBatch(prisma, pending)
      ).count;
    }
    scanned += references.length;
    options.onProgress?.({
      ...result,
      scanned,
      total,
      cursor,
    });
    if (references.length < batchSize) break;
  }
  return result;
}
