import type { Prisma } from "../../generated/prisma/client";
import { enqueueJobsBatch } from "../jobs/queue";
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
  findProceedingsWithLatestVersion,
  findStepsWithLatestVersion,
  latestProceedingVersion,
  latestStepVersion,
  updateProceedings,
  updateSteps,
} from "../db/index";
import type { StoredDoc, StoredStep } from "./types";
import { contentHash, stepContentHash } from "./normalize";
import { captureVersions } from "../../versioning";

export async function captureProceedingVersions(
  tx: Prisma.TransactionClient,
  runId: string,
  items: StoredDoc[],
  existing: Map<
    string,
    {
      latestVersionNo: number;
      version: { versionNo: number; contentHash: string | null } | null;
    }
  >,
) {
  if (!items.length)
    return new Map<
      StoredDoc,
      {
        status: "added" | "unchanged" | "duplicate";
        versionNo: number;
        created: boolean;
      }
    >();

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

  // Create missing proceedings first so version foreign keys resolve.
  const createdIds = new Set<string>();
  const toCreateRows: Prisma.ProceedingUncheckedCreateInput[] = [];
  for (const item of prepared) {
    if (!existing.has(item.key) && !createdIds.has(item.key)) {
      createdIds.add(item.key);
      toCreateRows.push({
        apiId: item.key,
        ...item.data,
        latestVersionNo: 1,
      });
    }
  }
  if (toCreateRows.length) await createProceedings(tx, toCreateRows);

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
      await createProceedingVersions(
        tx,
        entries.map(({ item, versionNo }) => ({
          proceedingApiId: item.key,
          versionNo,
          contentHash: item.hash,
          snapshot: {
            ...item.data,
            metadata: item.entry.raw,
          } as Prisma.InputJsonValue,
          sourceUpdatedAt: item.sourceUpdatedAt,
          runId,
        })),
      );
    },
    latestVersion: (apiId) => latestProceedingVersion(tx, apiId),
    createVersion: (item, versionNo) =>
      createProceedingVersion(tx, {
        proceedingApiId: item.key,
        versionNo,
        contentHash: item.hash,
        snapshot: {
          ...item.data,
          metadata: item.entry.raw,
        } as Prisma.InputJsonValue,
        sourceUpdatedAt: item.sourceUpdatedAt,
        runId,
      }),
  });

  const toUpdate: Parameters<typeof updateProceedings>[1] = [];
  const embeddingSpecs: Parameters<typeof enqueueJobsBatch>[1] = [];
  const result = new Map<
    StoredDoc,
    {
      status: "added" | "unchanged" | "duplicate";
      versionNo: number;
      created: boolean;
    }
  >();
  const seenCreated = new Set<string>();

  for (const item of prepared) {
    const outcome = versionOutcomes.get(item)!;
    const isFirstForNew =
      createdIds.has(item.key) && !seenCreated.has(item.key);
    if (isFirstForNew) {
      seenCreated.add(item.key);
    } else {
      toUpdate.push({
        apiId: item.key,
        ...item.data,
        ...(outcome.status === "added"
          ? { latestVersionNo: outcome.versionNo }
          : {}),
      });
    }
    if (outcome.status === "added") {
      embeddingSpecs.push(
        proceedingEmbeddingIdentity({
          runId,
          itemIndex: item.entry.index,
          electoralTerm: item.entry.doc.wahlperiode,
          apiId: item.key,
          versionNo: outcome.versionNo,
        }),
      );
    }
    result.set(item.entry, { ...outcome, created: isFirstForNew });
  }

  if (toUpdate.length) await updateProceedings(tx, toUpdate);
  if (embeddingSpecs.length) await enqueueJobsBatch(tx, embeddingSpecs);
  return result;
}

export async function captureStepVersions(
  tx: Prisma.TransactionClient,
  runId: string,
  items: StoredStep[],
  electoralTerm: number,
) {
  if (!items.length)
    return {
      outcomes: new Map<
        StoredStep,
        { status: "added" | "unchanged" | "duplicate"; versionNo: number }
      >(),
      embeddingSpecs: [] as Parameters<typeof enqueueJobsBatch>[1],
    };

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

  const createdIds = new Set<string>();
  const toCreateRows: Prisma.ProceedingStepUncheckedCreateInput[] = [];
  for (const item of prepared) {
    if (!existing.has(item.key) && !createdIds.has(item.key)) {
      createdIds.add(item.key);
      toCreateRows.push({
        apiId: item.key,
        ...item.data,
        latestVersionNo: 1,
      });
    }
  }
  if (toCreateRows.length) await createSteps(tx, toCreateRows);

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
      await createStepVersions(
        tx,
        entries.map(({ item, versionNo }) => ({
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
        })),
      );
    },
    latestVersion: (apiId) => latestStepVersion(tx, apiId),
    createVersion: (item, versionNo) =>
      createStepVersion(tx, {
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
      }),
  });

  const toUpdate: Parameters<typeof updateSteps>[1] = [];
  const embeddingSpecs: Parameters<typeof enqueueJobsBatch>[1] = [];
  const outcomes = new Map<
    StoredStep,
    { status: "added" | "unchanged" | "duplicate"; versionNo: number }
  >();
  const seenCreated = new Set<string>();

  for (const item of prepared) {
    const outcome = versionOutcomes.get(item)!;
    const isFirstForNew =
      createdIds.has(item.key) && !seenCreated.has(item.key);
    if (isFirstForNew) {
      seenCreated.add(item.key);
    } else {
      toUpdate.push({
        apiId: item.key,
        ...item.data,
        ...(outcome.status === "added"
          ? { latestVersionNo: outcome.versionNo }
          : {}),
      });
    }
    if (outcome.status === "added") {
      embeddingSpecs.push(
        stepEmbeddingIdentity({
          runId,
          itemIndex: item.entry.index,
          electoralTerm,
          apiId: item.key,
          versionNo: outcome.versionNo,
        }),
      );
    }
    outcomes.set(item.entry, outcome);
  }

  if (toUpdate.length) await updateSteps(tx, toUpdate);
  return { outcomes, embeddingSpecs };
}

export { findProceedingsWithLatestVersion };
