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
import { captureVersion } from "../../versioning";

export async function captureProceedingVersion(
  tx: Prisma.TransactionClient,
  runId: string,
  { doc, raw, index }: StoredDoc,
  known: boolean,
) {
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
  if (!known)
    await createProceeding(tx, { apiId: doc.id, ...data, latestVersionNo: 1 });
  const outcome = await captureVersion(hash, {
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
  });
  if (known)
    await updateProceeding(
      tx,
      doc.id,
      outcome.status === "added"
        ? { ...data, latestVersionNo: outcome.versionNo }
        : data,
    );
  if (outcome.status === "added")
    await enqueueProceedingEmbedding(tx, {
      runId,
      itemIndex: index,
      electoralTerm: doc.wahlperiode,
      apiId: doc.id,
      versionNo: outcome.versionNo,
    });
  return { ...outcome, created: !known };
}

export async function captureStepVersion(
  tx: Prisma.TransactionClient,
  runId: string,
  { doc, raw, fundstelleRest, index }: StoredStep,
  electoralTerm: number,
) {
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
  if (!known)
    await createStep(tx, { apiId: doc.id, ...data, latestVersionNo: 1 });
  const outcome = await captureVersion(hash, {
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
  });
  if (known)
    await updateStep(
      tx,
      doc.id,
      outcome.status === "added"
        ? { ...data, latestVersionNo: outcome.versionNo }
        : data,
    );
  if (outcome.status === "added")
    await enqueueStepEmbedding(tx, {
      runId,
      itemIndex: index,
      electoralTerm,
      apiId: doc.id,
      versionNo: outcome.versionNo,
    });
  return outcome;
}
