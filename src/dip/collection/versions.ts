import type { Prisma } from "../../generated/prisma/client";
import {
  enqueueProceedingEmbedding,
  enqueueStepEmbedding,
} from "../jobs/queue";
import {
  createProceeding,
  createProceedingVersion,
  createStep,
  createStepVersion,
  findStep,
  latestProceedingVersion,
  latestStepVersion,
  updateProceeding,
  updateStep,
} from "../db/index";
import type { StoredDoc, StoredStep } from "./types";
import { contentHash, stepContentHash } from "./normalize";
import { captureVersion, type VersionOutcome } from "../../versioning";

export async function captureProceedingVersion(
  tx: Prisma.TransactionClient,
  runId: string,
  { doc, raw, index }: StoredDoc,
  known: boolean,
): Promise<VersionOutcome> {
  const hash = contentHash(doc, raw);
  const sourceUpdatedAt = new Date(doc.aktualisiert);
  const data = {
    title: doc.titel,
    proceedingType: doc.vorgangstyp,
    electoralTerm: doc.wahlperiode,
    deliberationState: doc.beratungsstand ?? null,
    documentDate: doc.datum ? new Date(doc.datum) : null,
    sourceUpdatedAt,
    metadata: raw as Prisma.InputJsonValue,
    lastObservedAt: new Date(),
  };
  const latest = await latestProceedingVersion(tx, doc.id);
  return captureVersion(known, latest, hash, {
    createRecord: () =>
      createProceeding(tx, { apiId: doc.id, ...data, latestVersionNo: 1 }),
    createVersion: (versionNo) =>
      createProceedingVersion(tx, {
        proceedingApiId: doc.id,
        versionNo,
        contentHash: hash,
        snapshot: { ...data, metadata: raw } as Prisma.InputJsonValue,
        sourceUpdatedAt,
        runId,
      }),
    latestVersion: () => latestProceedingVersion(tx, doc.id),
    updateRecord: (versionNo) =>
      updateProceeding(
        tx,
        doc.id,
        versionNo === undefined
          ? data
          : { ...data, latestVersionNo: versionNo },
      ),
    afterVersion: (versionNo) =>
      enqueueProceedingEmbedding(tx, {
        runId,
        itemIndex: index,
        electoralTerm: doc.wahlperiode,
        apiId: doc.id,
        versionNo,
      }),
  });
}

export async function captureStepVersion(
  tx: Prisma.TransactionClient,
  runId: string,
  { doc, raw, fundstelleRest, index }: StoredStep,
  electoralTerm: number,
): Promise<VersionOutcome> {
  const fundstelle = { ...doc.fundstelle, ...fundstelleRest };
  const hash = stepContentHash(doc, raw, fundstelleRest);
  const sourceUpdatedAt = new Date(doc.aktualisiert);
  const data = {
    proceedingApiId: doc.vorgang_id,
    institution: doc.zuordnung,
    stepLabel: doc.vorgangsposition,
    title: doc.titel,
    documentType: doc.dokumentart,
    documentDate: new Date(doc.datum),
    sourceUpdatedAt,
    metadata: raw as Prisma.InputJsonValue,
    lastObservedAt: new Date(),
  };
  const known = await findStep(tx, doc.id);
  const latest = await latestStepVersion(tx, doc.id);
  return captureVersion(known !== null, latest, hash, {
    createRecord: () =>
      createStep(tx, { apiId: doc.id, ...data, latestVersionNo: 1 }),
    createVersion: (versionNo) =>
      createStepVersion(tx, {
        stepApiId: doc.id,
        versionNo,
        contentHash: hash,
        snapshot: {
          ...data,
          metadata: raw,
          fundstelle,
        } as Prisma.InputJsonValue,
        sourceUpdatedAt,
        runId,
      }),
    latestVersion: () => latestStepVersion(tx, doc.id),
    updateRecord: (versionNo) =>
      updateStep(
        tx,
        doc.id,
        versionNo === undefined
          ? data
          : { ...data, latestVersionNo: versionNo },
      ),
    afterVersion: (versionNo) =>
      enqueueStepEmbedding(tx, {
        runId,
        itemIndex: index,
        electoralTerm,
        apiId: doc.id,
        versionNo,
      }),
  });
}
