import { createHash } from "node:crypto";
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { PrismaClient } from "../../generated/prisma/client";

export type PutDocumentPdf = (key: string, bytes: Buffer) => Promise<void>;
export type ReadDocumentPdf = (key: string) => Promise<Buffer>;

// PDF variants are archived in object storage; PostgreSQL keeps only their
// identity and key. Keys are content-addressed, so retries and concurrent
// workers overwrite the same object instead of accumulating duplicates.
export function documentObjectKey(referenceId: string, byteHash: string) {
  return `documents/${referenceId}/${byteHash}.pdf`;
}

export function hashPdfBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let client: S3Client | undefined;

function r2(): S3Client {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey)
    throw new Error("R2 storage is not configured");
  client ??= new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    // R2 rejects the SDK's optional checksum headers on some operations.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return client;
}

export async function putDocumentPdf(key: string, bytes: Buffer) {
  const bucket = process.env.R2_BUCKET;
  if (!bucket) throw new Error("R2_BUCKET is not configured");
  await r2().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: bytes,
      ContentType: "application/pdf",
    }),
  );
}

export async function getDocumentPdf(key: string) {
  const bucket = process.env.R2_BUCKET;
  if (!bucket) throw new Error("R2_BUCKET is not configured");
  const result = await r2().send(
    new GetObjectCommand({ Bucket: bucket, Key: key }),
  );
  if (!result.Body) throw new Error("Archived PDF is empty");
  return Buffer.from(await result.Body.transformToByteArray());
}

// Upload before the database transaction: a failed upload retries the job, and
// a failed transaction leaves an unreferenced object that the same
// content-addressed key overwrites on retry.
export async function uploadVariantPdf(
  referenceId: string,
  bytes: Buffer,
  options: { byteHash?: string; putPdf?: PutDocumentPdf } = {},
) {
  const byteHash = options.byteHash ?? hashPdfBytes(bytes);
  const objectKey = documentObjectKey(referenceId, byteHash);
  await (options.putPdf ?? putDocumentPdf)(objectKey, bytes);
  return { byteHash, objectKey };
}

// ADR-0009 expand/contract writer: verify content-addressed integrity, upload
// legacy variant bytes to object storage, and clear the legacy database copy.
export async function archiveLegacyVariant(
  prisma: PrismaClient,
  variant: { id: string; referenceId: string; byteHash: string },
  bytes: Buffer,
  options: { putPdf?: PutDocumentPdf; dryRun?: boolean } = {},
) {
  if (hashPdfBytes(bytes) !== variant.byteHash)
    throw new Error("source bytes no longer match the stored hash");
  const objectKey = documentObjectKey(variant.referenceId, variant.byteHash);
  if (options.dryRun) return null;
  await (options.putPdf ?? putDocumentPdf)(objectKey, bytes);
  return prisma.documentContent.update({
    where: { id: variant.id },
    // The bytes now live in object storage, so the legacy database copy can be
    // reclaimed while keeping the column until contract cleanup drops it.
    data: { objectKey, bytes: null },
  });
}

export type ArchivedVariantRead =
  | { status: "ok"; bytes: Buffer }
  | { status: "missing" }
  | { status: "hash-mismatch" }
  | { status: "read-error" };

// ADR-0009 expand/contract reader: prefers the archived object key and falls
// back to legacy database bytes until all rows are backfilled, verifying
// SHA-256 integrity on every read.
export async function readArchivedVariantPdf(
  prisma: PrismaClient,
  variantId: string,
  readPdf: ReadDocumentPdf = getDocumentPdf,
): Promise<ArchivedVariantRead> {
  const row = await prisma.documentContent.findUnique({
    where: { id: variantId },
    select: { objectKey: true, bytes: true, byteHash: true },
  });
  if (!row || (!row.objectKey && !row.bytes)) return { status: "missing" };
  let bytes: Buffer;
  try {
    bytes = row.objectKey
      ? await readPdf(row.objectKey)
      : Buffer.from(row.bytes!);
  } catch {
    return { status: "read-error" };
  }
  if (hashPdfBytes(bytes) !== row.byteHash) return { status: "hash-mismatch" };
  return { status: "ok", bytes };
}
