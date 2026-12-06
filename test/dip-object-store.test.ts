import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import {
  archiveLegacyVariant,
  documentObjectKey,
  hashPdfBytes,
  readArchivedVariantPdf,
  uploadVariantPdf,
} from "../src/dip/documents/object-store.js";

type StoredRow = {
  id: string;
  objectKey: string | null;
  bytes: Uint8Array | null;
  byteHash: string;
};

function fakeStorePrisma(rows: Map<string, StoredRow>): PrismaClient {
  return {
    documentContent: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        rows.get(where.id) ?? null,
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { objectKey?: string | null; bytes?: Uint8Array | null };
      }) => {
        const current = rows.get(where.id);
        if (!current) throw new Error(`Missing row ${where.id}`);
        const updated = { ...current, ...data };
        rows.set(where.id, updated);
        return updated;
      },
    },
  } as unknown as PrismaClient;
}

test("uploadVariantPdf hashes bytes and stores under content-addressed key", async () => {
  const bytes = Buffer.from("%PDF-1.7 sample");
  const uploaded = new Map<string, Buffer>();
  const result = await uploadVariantPdf("ref-42", bytes, {
    putPdf: async (key, payload) => {
      uploaded.set(key, payload);
    },
  });

  const expectedHash = hashPdfBytes(bytes);
  assert.equal(result.byteHash, expectedHash);
  assert.equal(result.objectKey, documentObjectKey("ref-42", expectedHash));
  assert.deepEqual(uploaded.get(result.objectKey), bytes);
});

test("archiveLegacyVariant verifies hash, uploads, clears legacy bytes, and respects dryRun", async () => {
  const bytes = Buffer.from("%PDF-1.7 legacy");
  const byteHash = hashPdfBytes(bytes);
  const rows = new Map<string, StoredRow>([
    ["row-1", { id: "row-1", objectKey: null, bytes, byteHash }],
  ]);
  const prisma = fakeStorePrisma(rows);
  const uploaded = new Map<string, Buffer>();
  const putPdf = async (key: string, payload: Buffer) => {
    uploaded.set(key, payload);
  };

  await assert.rejects(
    archiveLegacyVariant(
      prisma,
      { id: "row-1", referenceId: "ref-1", byteHash },
      Buffer.from("tampered"),
      { putPdf },
    ),
    /no longer match the stored hash/,
  );
  assert.equal(uploaded.size, 0);

  const dry = await archiveLegacyVariant(
    prisma,
    { id: "row-1", referenceId: "ref-1", byteHash },
    bytes,
    { putPdf, dryRun: true },
  );
  assert.equal(dry, null);
  assert.equal(uploaded.size, 0);
  assert.equal(rows.get("row-1")?.objectKey, null);

  await archiveLegacyVariant(
    prisma,
    { id: "row-1", referenceId: "ref-1", byteHash },
    bytes,
    { putPdf },
  );
  const key = documentObjectKey("ref-1", byteHash);
  assert.deepEqual(uploaded.get(key), bytes);
  assert.equal(rows.get("row-1")?.objectKey, key);
  assert.equal(rows.get("row-1")?.bytes, null);
});

test("readArchivedVariantPdf prefers object storage, falls back to legacy bytes, and verifies hash", async () => {
  const bytes = Buffer.from("%PDF-1.7 verified");
  const byteHash = hashPdfBytes(bytes);
  const rows = new Map<string, StoredRow>([
    ["r2", { id: "r2", objectKey: "documents/1/a.pdf", bytes: null, byteHash }],
    ["legacy", { id: "legacy", objectKey: null, bytes, byteHash }],
    ["missing", { id: "missing", objectKey: null, bytes: null, byteHash }],
  ]);
  const prisma = fakeStorePrisma(rows);

  const fromR2 = await readArchivedVariantPdf(prisma, "r2", async (key) => {
    assert.equal(key, "documents/1/a.pdf");
    return bytes;
  });
  assert.deepEqual(fromR2, { status: "ok", bytes });

  const fromLegacy = await readArchivedVariantPdf(
    prisma,
    "legacy",
    async () => {
      throw new Error("should not call R2 for legacy row");
    },
  );
  assert.deepEqual(fromLegacy, { status: "ok", bytes });

  assert.deepEqual(
    await readArchivedVariantPdf(prisma, "missing", async () => bytes),
    { status: "missing" },
  );
  assert.deepEqual(
    await readArchivedVariantPdf(prisma, "r2", async () =>
      Buffer.from("other"),
    ),
    { status: "hash-mismatch" },
  );
  assert.deepEqual(
    await readArchivedVariantPdf(prisma, "r2", async () => {
      throw new Error("R2 down");
    }),
    { status: "read-error" },
  );
});
