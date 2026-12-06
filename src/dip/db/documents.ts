import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { qualifiedTable } from "../../db";
import type { Client } from "./client";

export function findDocumentReference(client: Client, stepApiId: string) {
  return client.documentReference.findUnique({ where: { stepApiId } });
}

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
    include: { step: { select: { institution: true, documentType: true } } },
  });
}

export function findDocumentReferenceForStep(
  client: Client,
  stepApiId: string,
) {
  return client.documentReference.findUnique({
    where: { stepApiId },
    include: { step: { select: { institution: true, documentType: true } } },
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

// Variant numbers only grow, even when an older variant is promoted back to
// latest: reused bytes must never reuse a number held by another variant.
async function maxDocumentVariantNo(client: Client, referenceId: string) {
  const result = await client.documentContent.aggregate({
    where: { referenceId },
    _max: { variantNo: true },
  });
  return result._max.variantNo ?? 0;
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
// concurrent worker, or creates the next monotonic variant and its pages.
export function storeDocumentVariant(
  prisma: PrismaClient,
  input: {
    referenceId: string;
    byteHash: string;
    objectKey: string;
    byteSize: number;
    finalUrl: string;
    pages: { page: number; text: string }[];
  },
) {
  return prisma.$transaction(async (tx) => {
    await lockDocumentReference(tx, input.referenceId);
    const existing = await findDocumentContentByHash(
      tx,
      input.referenceId,
      input.byteHash,
    );
    if (existing) {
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
    const variantNo = (await maxDocumentVariantNo(tx, input.referenceId)) + 1;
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
    return { content, reused: false };
  });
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

export function upsertDocumentReference(
  client: Client,
  data: Prisma.DocumentReferenceUncheckedCreateInput,
) {
  return client.documentReference.upsert({
    where: { stepApiId: data.stepApiId },
    create: data,
    update: {
      proceedingApiId: data.proceedingApiId,
      referenceId: data.referenceId,
      documentNumber: data.documentNumber,
      pdfUrl: data.pdfUrl,
      documentDate: data.documentDate,
      metadata: data.metadata,
      observedAt: new Date(),
    },
  });
}
