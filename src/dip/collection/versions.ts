import type { Prisma } from "../../generated/prisma/client";
import type { EnqueueSpec } from "../../jobs/index";
import {
  proceedingEmbeddingIdentity,
  stepEmbeddingIdentity,
} from "../jobs/identity";
import {
  createProceedingVersion,
  createProceedingVersions,
  createProceedings,
  createStepVersion,
  createStepVersions,
  createSteps,
  findStepsWithLatestVersion,
  latestProceedingVersion,
  latestStepVersion,
  updateProceedings,
  updateSteps,
} from "../db/index";
import type { StoredDoc, StoredStep } from "./types";
import { contentHash, stepContentHash } from "./normalize";
import { captureVersions } from "../../versioning";

type LatestVersionRow = {
  latestVersionNo: number;
  version: { versionNo: number; contentHash: string | null } | null;
};

type CapturedOutcome = {
  status: "added" | "unchanged" | "duplicate";
  versionNo: number;
};

// PostgreSQL aborts an active transaction on any constraint error (23505 /
// P2002). Running version inserts inside a savepoint lets `captureVersions`'s
// unique-violation fallback execute on a healthy transaction.
async function withSavepoint<T>(
  tx: Prisma.TransactionClient,
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
  try {
    const result = await run();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (error) {
    try {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`);
    } catch {
      // Preserve the original failure if the transaction itself dropped.
    }
    throw error;
  }
}

async function captureRecordVersions<
  Entry,
  Prepared extends { key: string; hash: string; entry: Entry },
  CreateRow,
  UpdateRow,
>(
  tx: Prisma.TransactionClient,
  prepared: Prepared[],
  existing: Map<string, LatestVersionRow>,
  adapter: {
    toCreateRow: (item: Prepared) => CreateRow;
    toUpdateRow: (item: Prepared, latestVersionNo?: number) => UpdateRow;
    createRecords: (rows: CreateRow[]) => Promise<unknown>;
    createVersions: (
      entries: { item: Prepared; versionNo: number }[],
    ) => Promise<unknown>;
    latestVersion: (
      key: string,
    ) => Promise<{ versionNo: number; contentHash: string | null } | null>;
    createVersion: (item: Prepared, versionNo: number) => Promise<unknown>;
    updateRecords: (rows: UpdateRow[]) => Promise<unknown>;
    toEmbeddingSpec: (item: Prepared, versionNo: number) => EnqueueSpec;
  },
) {
  const outcomes = new Map<Entry, CapturedOutcome>();
  const embeddingSpecs: EnqueueSpec[] = [];
  if (!prepared.length) return { outcomes, embeddingSpecs };

  // Create missing parent records first so version foreign keys resolve.
  const createdIds = new Set<string>();
  const toCreateRows: CreateRow[] = [];
  for (const item of prepared) {
    if (!existing.has(item.key) && !createdIds.has(item.key)) {
      createdIds.add(item.key);
      toCreateRows.push(adapter.toCreateRow(item));
    }
  }
  if (toCreateRows.length) await adapter.createRecords(toCreateRows);

  const versionOutcomes = await captureVersions(prepared, {
    latestVersions: async () => {
      const map = new Map<
        string,
        { versionNo: number; contentHash: string | null }
      >();
      for (const [apiId, row] of existing) {
        if (row.version) map.set(apiId, row.version);
      }
      return map;
    },
    createVersions: async (entries) => {
      await withSavepoint(tx, "capture_versions", () =>
        adapter.createVersions(entries),
      );
    },
    latestVersion: (apiId) => adapter.latestVersion(apiId),
    createVersion: (item, versionNo) =>
      withSavepoint(tx, "capture_version", () =>
        adapter.createVersion(item, versionNo),
      ),
  });

  const toUpdate: UpdateRow[] = [];
  const seenCreated = new Set<string>();

  for (const item of prepared) {
    const outcome = versionOutcomes.get(item)!;
    const isFirstForNew =
      createdIds.has(item.key) && !seenCreated.has(item.key);
    if (isFirstForNew) {
      seenCreated.add(item.key);
    } else {
      toUpdate.push(
        adapter.toUpdateRow(
          item,
          outcome.status === "added" ? outcome.versionNo : undefined,
        ),
      );
    }
    if (outcome.status === "added") {
      embeddingSpecs.push(adapter.toEmbeddingSpec(item, outcome.versionNo));
    }
    outcomes.set(item.entry, outcome);
  }

  if (toUpdate.length) await adapter.updateRecords(toUpdate);
  return { outcomes, embeddingSpecs };
}

export async function captureProceedingVersions(
  tx: Prisma.TransactionClient,
  runId: string,
  items: StoredDoc[],
  existing: Map<string, LatestVersionRow>,
) {
  const observedAt = new Date();
  const prepared = items.map((entry) => {
    const hash = contentHash(entry.doc, entry.raw);
    const sourceUpdatedAt = new Date(entry.doc.aktualisiert);
    const data = {
      title: entry.doc.titel,
      proceedingType: entry.doc.vorgangstyp,
      electoralTerm: entry.doc.wahlperiode,
      deliberationState: entry.doc.beratungsstand ?? null,
      documentDate: entry.doc.datum ? new Date(entry.doc.datum) : null,
      sourceUpdatedAt,
      metadata: entry.raw as Prisma.InputJsonValue,
      lastObservedAt: observedAt,
    };
    return { key: entry.doc.id, hash, entry, data, sourceUpdatedAt };
  });

  const toVersionRow = (
    item: (typeof prepared)[number],
    versionNo: number,
  ): Prisma.ProceedingVersionUncheckedCreateInput => ({
    proceedingApiId: item.key,
    versionNo,
    contentHash: item.hash,
    snapshot: {
      ...item.data,
      metadata: item.entry.raw,
    } as Prisma.InputJsonValue,
    sourceUpdatedAt: item.sourceUpdatedAt,
    runId,
  });

  return captureRecordVersions(tx, prepared, existing, {
    toCreateRow: (item) => ({
      apiId: item.key,
      ...item.data,
      latestVersionNo: 1,
    }),
    toUpdateRow: (item, latestVersionNo) => ({
      apiId: item.key,
      ...item.data,
      ...(latestVersionNo !== undefined ? { latestVersionNo } : {}),
    }),
    createRecords: (rows) => createProceedings(tx, rows),
    createVersions: (entries) =>
      createProceedingVersions(
        tx,
        entries.map(({ item, versionNo }) => toVersionRow(item, versionNo)),
      ),
    latestVersion: (apiId) => latestProceedingVersion(tx, apiId),
    createVersion: (item, versionNo) =>
      createProceedingVersion(tx, toVersionRow(item, versionNo)),
    updateRecords: (rows) => updateProceedings(tx, rows),
    toEmbeddingSpec: (item, versionNo) =>
      proceedingEmbeddingIdentity({
        runId,
        itemIndex: item.entry.index,
        electoralTerm: item.entry.doc.wahlperiode,
        apiId: item.key,
        versionNo,
      }),
  });
}

export async function captureStepVersions(
  tx: Prisma.TransactionClient,
  runId: string,
  items: StoredStep[],
  electoralTerm: number,
) {
  if (!items.length) {
    return {
      outcomes: new Map<StoredStep, CapturedOutcome>(),
      embeddingSpecs: [] as EnqueueSpec[],
    };
  }
  const existing = await findStepsWithLatestVersion(
    tx,
    items.map((item) => item.doc.id),
  );
  const observedAt = new Date();
  const prepared = items.map((entry) => {
    const fundstelle = { ...entry.doc.fundstelle, ...entry.fundstelleRest };
    const hash = stepContentHash(entry.doc, entry.raw, entry.fundstelleRest);
    const sourceUpdatedAt = new Date(entry.doc.aktualisiert);
    const data = {
      proceedingApiId: entry.doc.vorgang_id,
      institution: entry.doc.zuordnung,
      stepLabel: entry.doc.vorgangsposition,
      title: entry.doc.titel,
      documentType: entry.doc.dokumentart,
      documentDate: new Date(entry.doc.datum),
      sourceUpdatedAt,
      metadata: entry.raw as Prisma.InputJsonValue,
      lastObservedAt: observedAt,
    };
    return {
      key: entry.doc.id,
      hash,
      entry,
      data,
      fundstelle,
      sourceUpdatedAt,
    };
  });

  const toVersionRow = (
    item: (typeof prepared)[number],
    versionNo: number,
  ): Prisma.ProceedingStepVersionUncheckedCreateInput => ({
    stepApiId: item.key,
    versionNo,
    contentHash: item.hash,
    snapshot: {
      ...item.data,
      metadata: item.entry.raw,
      fundstelle: item.fundstelle,
    } as Prisma.InputJsonValue,
    sourceUpdatedAt: item.sourceUpdatedAt,
    runId,
  });

  return captureRecordVersions(tx, prepared, existing, {
    toCreateRow: (item) => ({
      apiId: item.key,
      ...item.data,
      latestVersionNo: 1,
    }),
    toUpdateRow: (item, latestVersionNo) => ({
      apiId: item.key,
      ...item.data,
      ...(latestVersionNo !== undefined ? { latestVersionNo } : {}),
    }),
    createRecords: (rows) => createSteps(tx, rows),
    createVersions: (entries) =>
      createStepVersions(
        tx,
        entries.map(({ item, versionNo }) => toVersionRow(item, versionNo)),
      ),
    latestVersion: (apiId) => latestStepVersion(tx, apiId),
    createVersion: (item, versionNo) =>
      createStepVersion(tx, toVersionRow(item, versionNo)),
    updateRecords: (rows) => updateSteps(tx, rows),
    toEmbeddingSpec: (item, versionNo) =>
      stepEmbeddingIdentity({
        runId,
        itemIndex: item.entry.index,
        electoralTerm,
        apiId: item.key,
        versionNo,
      }),
  });
}
