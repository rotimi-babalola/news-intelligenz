import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { RateLimitedError, parseRetryAfterMs } from "../../jobs/index";
import {
  countProceedingsByTerm,
  findProceedingsWithLatestVersion,
  insertParliamentaryDiscoveries,
  upsertDipCandidates,
} from "../db/index";
import { enqueueJobsBatch } from "../jobs/queue";
import {
  DIP_API_BASE_URL,
  PAGE_WRITE_BATCH_SIZE,
  VORGANG_ENDPOINT,
} from "../constants";
import { TerminalPageError, collectDipPages } from "./pages";
import type {
  CollectVorgangOptions,
  CollectVorgangResult,
  FetchVorgangPage,
  StoredDoc,
} from "./types";
import { toStored } from "./normalize";
import { captureProceedingVersions } from "./versions";

export type {
  CollectVorgangOptions,
  CollectVorgangResult,
  FetchVorgangPage,
  VorgangPage,
} from "./types";

// DIP /vorgang import. Collection state persists idempotently in PostgreSQL:
// rerunning a run reuses its rows, and the checkpoint advances only after all
// pages are durably stored. Embedding and PDF work (later slices) enqueue
// independently and never hold the checkpoint open.

// Shared with step collection for missing-parent backfill: stores one page of
// validated proceedings idempotently in bulk set-based writes, honoring the
// local cap.
export async function storeProceedingPage(
  tx: Prisma.TransactionClient,
  runId: string,
  stored: StoredDoc[],
  cap: number | undefined,
) {
  if (!stored.length)
    return { versionsAdded: 0, capped: 0, cappedIds: new Set<string>() };

  const existing = await findProceedingsWithLatestVersion(
    tx,
    stored.map(({ doc }) => doc.id),
  );
  // The page transaction holds the scope advisory lock, so one count per
  // term per page stays exact across concurrent same-scope writers.
  const remainingByTerm = new Map<number, number>();
  if (cap !== undefined) {
    for (const term of new Set(stored.map(({ doc }) => doc.wahlperiode))) {
      const count = await countProceedingsByTerm(tx, term);
      remainingByTerm.set(term, Math.max(0, cap - count));
    }
  }

  const kept: StoredDoc[] = [];
  const plannedNewIds = new Set<string>();
  const cappedIds = new Set<string>();
  const candidateRows: Parameters<typeof upsertDipCandidates>[1] = [];
  let capped = 0;

  for (const item of stored) {
    const known = existing.has(item.doc.id) || plannedNewIds.has(item.doc.id);
    if (!known && cap !== undefined) {
      const remaining = remainingByTerm.get(item.doc.wahlperiode) ?? 0;
      if (remaining <= 0) {
        capped += 1;
        cappedIds.add(item.doc.id);
        candidateRows.push({
          runId,
          itemIndex: item.index,
          metadata: { endpoint: VORGANG_ENDPOINT, id: item.doc.id },
          errors: [],
        });
        continue;
      }
      remainingByTerm.set(item.doc.wahlperiode, remaining - 1);
      plannedNewIds.add(item.doc.id);
    }
    kept.push(item);
  }

  const { outcomes, embeddingSpecs } = await captureProceedingVersions(
    tx,
    runId,
    kept,
    existing,
  );
  let versionsAdded = 0;
  const discoveryRows: Parameters<typeof insertParliamentaryDiscoveries>[1] =
    [];

  for (const item of kept) {
    const outcome = outcomes.get(item)!;
    if (outcome.status === "duplicate") continue;
    if (outcome.status === "added") versionsAdded += 1;
    candidateRows.push({
      runId,
      itemIndex: item.index,
      metadata: { endpoint: VORGANG_ENDPOINT, id: item.doc.id },
      errors: [],
    });
    discoveryRows.push({
      runId,
      entity: "vorgang",
      apiId: item.doc.id,
    });
  }

  if (embeddingSpecs.length) await enqueueJobsBatch(tx, embeddingSpecs);
  if (candidateRows.length) await upsertDipCandidates(tx, candidateRows);
  if (discoveryRows.length)
    await insertParliamentaryDiscoveries(tx, discoveryRows);

  return { versionsAdded, capped, cappedIds };
}

export async function collectVorgang(
  prisma: PrismaClient,
  options: CollectVorgangOptions,
): Promise<CollectVorgangResult> {
  const lockKey = `dip:${VORGANG_ENDPOINT}:${options.electoralTerm}`;
  const { backfilled: _backfilled, ...result } = await collectDipPages(
    prisma,
    VORGANG_ENDPOINT,
    options,
    async (documents, firstIndex, runId) => {
      const storedDocs: StoredDoc[] = [];
      const invalidDocs: { index: number; error: string; id: string | null }[] =
        [];
      for (const [offset, input] of documents.entries()) {
        const converted = toStored(input, firstIndex + offset);
        if ("error" in converted) {
          invalidDocs.push({
            index: converted.index,
            error: converted.error,
            id:
              typeof input === "object" && input !== null && "id" in input
                ? String((input as Record<string, unknown>)["id"])
                : null,
          });
        } else {
          storedDocs.push(converted);
        }
      }
      if (invalidDocs.length) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
          await upsertDipCandidates(
            tx,
            invalidDocs.map(({ index, error, id }) => ({
              runId,
              itemIndex: index,
              metadata: { endpoint: VORGANG_ENDPOINT, id },
              errors: [error],
            })),
          );
        });
      }
      const counts = { versionsAdded: 0, capped: 0 };
      for (let i = 0; i < storedDocs.length; i += PAGE_WRITE_BATCH_SIZE) {
        const batch = await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
            return storeProceedingPage(
              tx,
              runId,
              storedDocs.slice(i, i + PAGE_WRITE_BATCH_SIZE),
              options.proceedingCap,
            );
          },
          { timeout: 30_000 },
        );
        counts.versionsAdded += batch.versionsAdded;
        counts.capped += batch.capped;
      }
      let maxObserved: Date | null = null;
      for (const { doc } of storedDocs) {
        const observed = new Date(doc.aktualisiert);
        if (!maxObserved || observed > maxObserved) maxObserved = observed;
      }
      return {
        valid: storedDocs.length,
        invalid: invalidDocs.length,
        stored: storedDocs.length - counts.capped,
        backfilled: 0,
        ...counts,
        maxObserved,
      };
    },
  );
  return result;
}

// Live page fetcher for operational use (tests inject fakes). Sends explicit
// timezone offsets; callers pass real Date objects, never bare local times.
export function liveVorgangFetcher(apiKey: string): FetchVorgangPage {
  return async ({
    wahlperiode,
    aktualisiertStart,
    aktualisiertEnd,
    cursor,
  }) => {
    // The API names its filters f.wahlperiode etc.; URLSearchParams encodes
    // the dots literally, which the endpoint accepts.
    const query = new URLSearchParams({ format: "json" });
    query.set("f.wahlperiode", String(wahlperiode));
    if (aktualisiertStart) query.set("f.aktualisiert.start", aktualisiertStart);
    if (aktualisiertEnd) query.set("f.aktualisiert.end", aktualisiertEnd);
    if (cursor) query.set("cursor", cursor);
    const response = await fetch(`${DIP_API_BASE_URL}/vorgang?${query}`, {
      headers: { Authorization: `ApiKey ${apiKey}` },
    });
    if (response.status === 429)
      throw new RateLimitedError(
        "DIP /vorgang responded 429",
        parseRetryAfterMs(response.headers.get("retry-after")) ?? 60_000,
      );
    if (!response.ok) {
      const message = `DIP /vorgang responded ${response.status}`;
      if (response.status >= 400 && response.status < 500)
        throw new TerminalPageError(message);
      throw new Error(message);
    }
    const body = (await response.json()) as {
      documents?: unknown[];
      cursor?: string;
      numFound?: number;
    };
    if (!Array.isArray(body.documents) || typeof body.cursor !== "string")
      throw new Error("DIP /vorgang returned an unexpected payload");
    return {
      documents: body.documents,
      cursor: body.cursor,
      numFound: body.numFound ?? 0,
    };
  };
}
