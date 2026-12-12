import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { qualifiedTable } from "../../db";
import type { Client } from "./client";

// Steps are discovered by collection runs; the latest encounter supplies the
// run a later on-demand document job belongs to.
export function latestStepDiscovery(client: Client, apiId: string) {
  return client.parliamentaryDiscovery.findFirst({
    where: { entity: "vorgangsposition", apiId },
    orderBy: { discoveredAt: "desc" },
  });
}

export async function latestStepDiscoveries(client: Client, apiIds: string[]) {
  const rows = await client.parliamentaryDiscovery.findMany({
    where: { entity: "vorgangsposition", apiId: { in: apiIds } },
    orderBy: { discoveredAt: "desc" },
    select: { apiId: true, runId: true },
  });
  const latest = new Map<string, string>();
  for (const row of rows)
    if (!latest.has(row.apiId)) latest.set(row.apiId, row.runId);
  return latest;
}

// A reference id may be cited by more than one step; on-demand requests only
// need one stored citation to resolve metadata for the document.
export function findDocumentReferenceById(client: Client, referenceId: string) {
  return client.documentReference.findFirst({
    where: { referenceId },
    orderBy: { observedAt: "desc" },
    include: {
      step: {
        select: {
          institution: true,
          documentType: true,
          stepLabel: true,
          title: true,
        },
      },
    },
  });
}

export function findDocumentReferenceForStep(
  client: Client,
  stepApiId: string,
) {
  return client.documentReference.findUnique({
    where: { stepApiId },
    include: {
      step: {
        select: {
          institution: true,
          documentType: true,
          stepLabel: true,
          title: true,
        },
      },
    },
  });
}

export function findDocumentContentByHash(
  client: Client,
  referenceId: string,
  byteHash: string,
) {
  return client.documentContent.findUnique({
    where: { referenceId_byteHash: { referenceId, byteHash } },
  });
}

export function latestDocumentContent(client: Client, referenceId: string) {
  return client.documentContent.findFirst({
    where: { referenceId, isLatest: true },
    orderBy: { variantNo: "desc" },
  });
}

export function latestDocumentContents(client: Client, referenceIds: string[]) {
  return client.documentContent.findMany({
    where: { referenceId: { in: referenceIds }, isLatest: true },
    orderBy: [{ referenceId: "asc" }, { variantNo: "desc" }],
    select: {
      id: true,
      referenceId: true,
      variantNo: true,
      byteHash: true,
      requestedUrl: true,
    },
  });
}

export function documentJobsByKey(client: Client, dedupeKeys: string[]) {
  return client.processingJob.findMany({
    where: { dedupeKey: { in: dedupeKeys } },
    select: { dedupeKey: true },
  });
}

// One row per referenced document: the latest observation wins, so a changed
// URL or date is queued as its current revision rather than an older one.
export function listLatestDocumentReferences(
  client: Client,
  options: { afterReferenceId?: string; take: number },
) {
  return client.documentReference.findMany({
    where: {
      pdfUrl: { not: null },
      ...(options.afterReferenceId
        ? { referenceId: { gt: options.afterReferenceId } }
        : {}),
    },
    distinct: ["referenceId"],
    orderBy: [{ referenceId: "asc" }, { observedAt: "desc" }],
    take: options.take,
    select: {
      stepApiId: true,
      referenceId: true,
      documentNumber: true,
      pdfUrl: true,
      documentDate: true,
      metadata: true,
      step: { select: { institution: true, documentType: true } },
    },
  });
}

export async function countDocumentReferences(
  client: Client,
  options: { throughReferenceId?: string } = {},
) {
  const rows = await client.$queryRawUnsafe<{ count: bigint }[]>(
    `SELECT count(DISTINCT reference_id) AS count
     FROM ${qualifiedTable("document_references")}
     WHERE pdf_url IS NOT NULL
     ${options.throughReferenceId ? "AND reference_id <= $1" : ""}`,
    ...(options.throughReferenceId ? [options.throughReferenceId] : []),
  );
  return Number(rows[0]?.count ?? 0);
}

export function findDocumentChunk(
  client: Client,
  contentId: string,
  pageNo: number,
  chunkNo: number,
) {
  return client.documentChunk.findUnique({
    where: { contentId_pageNo_chunkNo: { contentId, pageNo, chunkNo } },
  });
}

export async function findDocumentChunksByRef(
  client: Client,
  keys: {
    referenceId: string;
    variantNo: number;
    pageNo: number;
    chunkNo: number;
  }[],
) {
  if (!keys.length)
    return new Map<string, { contentExists: boolean; text: string | null }>();
  const rows = (await client.$queryRawUnsafe(
    `SELECT k.reference_id AS "referenceId",
            k.variant_no AS "variantNo",
            k.page_no AS "pageNo",
            k.chunk_no AS "chunkNo",
            (c.id IS NOT NULL) AS "contentExists",
            dc.text AS "text"
     FROM unnest($1::text[], $2::int[], $3::int[], $4::int[])
       AS k(reference_id, variant_no, page_no, chunk_no)
     LEFT JOIN ${qualifiedTable("document_contents")} c
       ON c.reference_id = k.reference_id AND c.variant_no = k.variant_no
     LEFT JOIN ${qualifiedTable("document_chunks")} dc
       ON dc.content_id = c.id AND dc.page_no = k.page_no AND dc.chunk_no = k.chunk_no`,
    keys.map((item) => item.referenceId),
    keys.map((item) => item.variantNo),
    keys.map((item) => item.pageNo),
    keys.map((item) => item.chunkNo),
  )) as {
    referenceId: string;
    variantNo: number;
    pageNo: number;
    chunkNo: number;
    contentExists: boolean;
    text: string | null;
  }[];
  const map = new Map<
    string,
    { contentExists: boolean; text: string | null }
  >();
  for (const row of rows) {
    map.set(
      `${row.referenceId}\0${row.variantNo}\0${row.pageNo}\0${row.chunkNo}`,
      { contentExists: row.contentExists, text: row.text },
    );
  }
  return map;
}

export function listDocumentChunks(client: Client, contentId: string) {
  return client.documentChunk.findMany({
    where: { contentId },
    orderBy: [{ pageNo: "asc" }, { chunkNo: "asc" }],
  });
}

export function createDocumentChunks(
  client: Client,
  data: Prisma.DocumentChunkCreateManyInput[],
) {
  return client.documentChunk.createMany({ data, skipDuplicates: true });
}

// Concurrent revisions of one document must not pick the same variant number
// or leave two rows marked latest. The lock is per reference and short-lived.
function lockDocumentReference(
  tx: Prisma.TransactionClient,
  referenceId: string,
) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${referenceId}, 0))`;
}

function supersedeDocumentContents(client: Client, referenceId: string) {
  return client.documentContent.updateMany({
    where: { referenceId, isLatest: true },
    data: { isLatest: false },
  });
}

export function findDocumentContent(
  client: Client,
  referenceId: string,
  variantNo: number,
) {
  return client.documentContent.findUnique({
    where: { referenceId_variantNo: { referenceId, variantNo } },
  });
}

// Advisory-locked variant persistence: reuses an identical hash stored by a
// concurrent worker, or creates the next monotonic variant along with its
// pages, optional precomputed chunks, and optional detected sections in one
// transaction without reading written rows back from PostgreSQL.
export function storeDocumentVariant(
  prisma: PrismaClient,
  input: {
    referenceId: string;
    byteHash: string;
    objectKey: string;
    byteSize: number;
    finalUrl: string;
    requestedUrl?: string;
    pages: { page: number; text: string }[];
    chunks?: { pageNo: number; chunkNo: number; text: string }[];
    sections?: {
      sectionNo: number;
      label: string;
      title: string;
      startPage: number;
      endPage: number;
    }[];
    chunkBatchSize?: number;
  },
) {
  return prisma.$transaction(
    async (tx) => {
      // Acquire the per-reference advisory lock in its own statement before
      // reading document_contents so PostgreSQL READ COMMITTED takes a fresh
      // snapshot that observes any variant committed by a previous lock holder.
      await lockDocumentReference(tx, input.referenceId);
      const contentsTable = qualifiedTable("document_contents");
      const [meta] = (await tx.$queryRawUnsafe(
        `SELECT (SELECT COALESCE(MAX(variant_no), 0)::int FROM ${contentsTable} WHERE reference_id = $1) AS "maxVariantNo",
                (SELECT id FROM ${contentsTable} WHERE reference_id = $1 AND byte_hash = $2 LIMIT 1) AS "existingId"`,
        input.referenceId,
        input.byteHash,
      )) as { maxVariantNo: number; existingId: string | null }[];

      if (meta?.existingId) {
        const existing = await tx.documentContent.findUniqueOrThrow({
          where: { id: meta.existingId },
        });
        if (existing.isLatest) return { content: existing, reused: true };
        await supersedeDocumentContents(tx, input.referenceId);
        return {
          content: await tx.documentContent.update({
            where: { id: existing.id },
            data: { isLatest: true },
          }),
          reused: true,
        };
      }

      const maxVariantNo = meta?.maxVariantNo ?? 0;
      const variantNo = maxVariantNo + 1;
      if (maxVariantNo > 0)
        await supersedeDocumentContents(tx, input.referenceId);
      const content = await tx.documentContent.create({
        data: {
          referenceId: input.referenceId,
          variantNo,
          byteHash: input.byteHash,
          byteSize: input.byteSize,
          pageCount: input.pages.length,
          objectKey: input.objectKey,
          sourceUrl: input.finalUrl,
          ...(input.requestedUrl !== undefined
            ? { requestedUrl: input.requestedUrl }
            : {}),
        },
      });
      if (input.pages.length)
        await tx.documentPage.createMany({
          data: input.pages.map((page) => ({
            contentId: content.id,
            pageNo: page.page,
            text: page.text,
          })),
        });
      if (input.chunks?.length) {
        const batchSize = input.chunkBatchSize ?? 500;
        for (let i = 0; i < input.chunks.length; i += batchSize) {
          await tx.documentChunk.createMany({
            data: input.chunks.slice(i, i + batchSize).map((chunk) => ({
              contentId: content.id,
              pageNo: chunk.pageNo,
              chunkNo: chunk.chunkNo,
              text: chunk.text,
            })),
            skipDuplicates: true,
          });
        }
      }
      if (input.sections?.length) {
        await tx.documentSection.createMany({
          data: input.sections.map((section) => ({
            contentId: content.id,
            ...section,
          })),
          skipDuplicates: true,
        });
      }
      return { content, reused: false };
    },
    { timeout: 30_000 },
  );
}

export function promoteDocumentVariant(
  prisma: PrismaClient,
  referenceId: string,
  contentId: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockDocumentReference(tx, referenceId);
    await supersedeDocumentContents(tx, referenceId);
    return tx.documentContent.update({
      where: { id: contentId },
      data: { isLatest: true },
    });
  });
}

export function setDocumentRequestedUrl(
  client: Client,
  contentId: string,
  requestedUrl: string,
) {
  return client.documentContent.update({
    where: { id: contentId },
    data: { requestedUrl },
  });
}

export function updateDocumentArchiveKey(
  client: Client,
  contentId: string,
  objectKey: string,
) {
  return client.documentContent.update({
    where: { id: contentId },
    // The bytes now live in object storage, so the legacy database copy can be
    // reclaimed while keeping the column until contract cleanup drops it.
    data: { objectKey, bytes: null },
  });
}

export function readDocumentArchiveFields(client: Client, contentId: string) {
  return client.documentContent.findUnique({
    where: { id: contentId },
    select: { objectKey: true, bytes: true, byteHash: true },
  });
}

export function listUnarchivedDocumentContents(
  client: Client,
  options: { cursor?: string; take: number },
) {
  return client.documentContent.findMany({
    where: {
      OR: [{ objectKey: null }, { objectKey: "" }],
      ...(options.cursor ? { id: { gt: options.cursor } } : {}),
    },
    orderBy: { id: "asc" },
    take: options.take,
  });
}

export function listLatestDocumentContentIds(client: Client) {
  return client.documentContent.findMany({
    where: { isLatest: true },
    select: { id: true },
    orderBy: { id: "asc" },
  });
}

export function listLatestDocumentContentsPage(
  client: Client,
  options: { cursor?: string; take: number },
) {
  return client.documentContent.findMany({
    where: { isLatest: true },
    select: { id: true, referenceId: true, variantNo: true },
    orderBy: { id: "asc" },
    take: options.take,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
  });
}

export function listDocumentPages(client: Client, contentId: string) {
  return client.documentPage.findMany({
    where: { contentId },
    orderBy: { pageNo: "asc" },
  });
}

export function listBoundedDocumentPages(
  client: Client,
  contentId: string,
  startPage: number,
  limit: number,
) {
  return client.documentPage.findMany({
    where: { contentId, pageNo: { gte: startPage } },
    orderBy: { pageNo: "asc" },
    take: limit,
    select: { pageNo: true, text: true },
  });
}

export function findDocumentPage(
  client: Client,
  contentId: string,
  pageNo: number,
) {
  return client.documentPage.findUnique({
    where: { contentId_pageNo: { contentId, pageNo } },
  });
}

export function listDocumentSections(client: Client, contentId: string) {
  return client.documentSection.findMany({
    where: { contentId },
    orderBy: { sectionNo: "asc" },
  });
}

export function createDocumentSections(
  client: Client,
  data: Prisma.DocumentSectionUncheckedCreateInput[],
) {
  return client.documentSection.createMany({ data, skipDuplicates: true });
}

export async function findDocumentReferencesBySteps(
  client: Client,
  stepApiIds: string[],
) {
  if (!stepApiIds.length)
    return new Map<
      string,
      {
        stepApiId: string;
        referenceId: string;
        documentNumber: string;
        pdfUrl: string | null;
        documentDate: Date | null;
      }
    >();
  const rows = await client.documentReference.findMany({
    where: { stepApiId: { in: [...new Set(stepApiIds)] } },
    select: {
      stepApiId: true,
      referenceId: true,
      documentNumber: true,
      pdfUrl: true,
      documentDate: true,
    },
  });
  return new Map(rows.map((row) => [row.stepApiId, row]));
}

export function upsertDocumentReferences(
  client: Client,
  rows: {
    stepApiId: string;
    proceedingApiId: string;
    referenceId: string;
    documentNumber: string;
    pdfUrl: string | null;
    documentDate: Date | null;
    metadata: Prisma.InputJsonValue;
  }[],
) {
  if (!rows.length) return Promise.resolve(0);
  const deduped = new Map(rows.map((row) => [row.stepApiId, row]));
  const items = [...deduped.values()];
  const observedAt = new Date();
  return client.$executeRawUnsafe(
    `INSERT INTO ${qualifiedTable("document_references")}
       (step_id, proceeding_id, reference_id, document_number, pdf_url, document_date, metadata, observed_at)
     SELECT t.step_id, t.proceeding_id, t.reference_id, t.document_number,
            t.pdf_url, t.document_date, t.metadata::jsonb, $8::timestamptz
     FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::date[], $7::text[]
     ) AS t(step_id, proceeding_id, reference_id, document_number, pdf_url, document_date, metadata)
     ON CONFLICT (step_id) DO UPDATE SET
       proceeding_id = EXCLUDED.proceeding_id,
       reference_id = EXCLUDED.reference_id,
       document_number = EXCLUDED.document_number,
       pdf_url = EXCLUDED.pdf_url,
       document_date = EXCLUDED.document_date,
       metadata = EXCLUDED.metadata,
       observed_at = EXCLUDED.observed_at`,
    items.map((item) => item.stepApiId),
    items.map((item) => item.proceedingApiId),
    items.map((item) => item.referenceId),
    items.map((item) => item.documentNumber),
    items.map((item) => item.pdfUrl),
    items.map((item) => item.documentDate),
    items.map((item) => JSON.stringify(item.metadata)),
    observedAt,
  );
}
