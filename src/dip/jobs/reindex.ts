import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { ensureRun } from "../../run.repository";
import {
  EMBED_PROCEEDING,
  EMBED_STEP,
  REINDEX_DOCUMENT_PAGE_SIZE,
  REINDEX_PAGE_SIZE,
} from "../constants";
import {
  listDocumentPages,
  listLatestDocumentContentsPage,
  listProceedingsPage,
  listStepsPage,
} from "../db/index";
import { enqueueDocumentEmbeddings, enqueueRecordReindex } from "./queue";
import { ensureDocumentChunks } from "../documents/chunks";
import { ensureDocumentSections } from "../documents/sections";

// A model gets its own jobs, while source versions and extracted pages stay shared.
export async function enqueueDipReindex(
  prisma: PrismaClient,
  model: string,
  samplePercent = 100,
) {
  if (
    !Number.isInteger(samplePercent) ||
    samplePercent < 1 ||
    samplePercent > 100
  )
    throw new Error("Sample percent must be an integer from 1 to 100");
  const selected = (entity: string, id: string) =>
    createHash("sha256").update(`${entity}:${id}`).digest().readUInt32BE(0) /
      2 ** 32 <
    samplePercent / 100;
  const runId = `embedding-reindex:${model}`;
  await ensureRun(prisma, {
    id: runId,
    // Legacy `feedId` column: holds the reindex source key, not a feed id.
    feedId: "/reindex",
    sourceKind: "dip_endpoint",
    inputHash: model,
    status: "completed",
    completedAt: new Date(),
  });
  const counts = { proceedings: 0, steps: 0, chunks: 0 };
  let cursor: string | undefined;
  do {
    const rows = await listProceedingsPage(prisma, {
      cursor,
      take: REINDEX_PAGE_SIZE,
    });
    if (!rows.length) break;
    const result = await enqueueRecordReindex(prisma, {
      runId,
      model,
      operation: EMBED_PROCEEDING,
      rows: rows.filter(
        (row) => row.latestVersionNo > 0 && selected("vorgang", row.apiId),
      ),
    });
    counts.proceedings += result.count;
    cursor = rows.at(-1)!.apiId;
    if (rows.length < REINDEX_PAGE_SIZE) break;
  } while (true);
  cursor = undefined;
  do {
    const rows = await listStepsPage(prisma, {
      cursor,
      take: REINDEX_PAGE_SIZE,
    });
    if (!rows.length) break;
    const result = await enqueueRecordReindex(prisma, {
      runId,
      model,
      operation: EMBED_STEP,
      rows: rows.filter(
        (row) =>
          row.latestVersionNo > 0 && selected("vorgangsposition", row.apiId),
      ),
    });
    counts.steps += result.count;
    cursor = rows.at(-1)!.apiId;
    if (rows.length < REINDEX_PAGE_SIZE) break;
  } while (true);
  cursor = undefined;
  do {
    const rows = await listLatestDocumentContentsPage(prisma, {
      cursor,
      take: REINDEX_DOCUMENT_PAGE_SIZE,
    });
    if (!rows.length) break;
    for (const content of rows) {
      if (!selected("dokument", content.referenceId)) continue;
      const pages = await listDocumentPages(prisma, content.id);
      const chunks = await ensureDocumentChunks(prisma, content.id, pages);
      await ensureDocumentSections(prisma, content.id, pages);
      counts.chunks += await enqueueDocumentEmbeddings(prisma, {
        runId,
        itemIndex: null,
        electoralTerm: null,
        referenceId: content.referenceId,
        variantNo: content.variantNo,
        chunks,
        model,
      });
    }
    cursor = rows.at(-1)!.id;
    if (rows.length < REINDEX_DOCUMENT_PAGE_SIZE) break;
  } while (true);
  return counts;
}
