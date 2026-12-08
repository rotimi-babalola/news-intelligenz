import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { mapConcurrent } from "../../concurrency";
import { RateLimitedError, parseRetryAfterMs } from "../../jobs/index";
import {
  findDocumentReferencesBySteps,
  insertParliamentaryDiscoveries,
  listExistingProceedingApiIds,
  listProceedingApiIdsByTerm,
  upsertDipCandidates,
  upsertDocumentReferences,
} from "../db/index";
import {
  DIP_API_BASE_URL,
  DIP_PARENT_FETCH_CONCURRENCY,
  HOT_DOCUMENT_MS,
  PAGE_WRITE_BATCH_SIZE,
  STEPS_ENDPOINT,
  VORGANG_ENDPOINT,
} from "../constants";
import { documentProcessingIdentity } from "../jobs/identity";
import { enqueueJobsBatch } from "../jobs/queue";
import { TerminalPageError, collectDipPages } from "./pages";
import type {
  CollectStepsOptions,
  CollectStepsResult,
  StoredDoc,
  StoredStep,
} from "./types";
import { toStored, toStoredStep } from "./normalize";
import { storeProceedingPage } from "./proceedings";
import { captureStepVersions } from "./versions";

// Older references wait for an on-demand request; the document date is never a
// sync filter, only this queue selection.
function isHotDocument(documentDate: Date, now: Date) {
  const ageMs = now.getTime() - documentDate.getTime();
  return ageMs >= 0 && ageMs <= HOT_DOCUMENT_MS;
}

export type {
  CollectStepsOptions,
  CollectStepsResult,
  FetchStepPage,
  FetchVorgang,
  StepPage,
} from "./types";

// DIP /vorgangsposition import. Steps link to proceedings through vorgang_id;
// a step whose parent is not stored is retained either way — unresolved
// parents stay inspectable on the step row, never silently discarded. An
// optional single-item parent fetch backfills genuinely missing context, but
// independently fetched endpoints are not an atomic snapshot and complete
// lifecycle coverage is never claimed from term filters alone.

async function storeStepsPage(
  tx: Prisma.TransactionClient,
  runId: string,
  steps: StoredStep[],
  parent: {
    followStored: boolean;
    cap: number | undefined;
    fetched: ReadonlyMap<string, StoredDoc>;
    electoralTerm: number;
    now: Date;
  },
) {
  if (!steps.length) return { versionsAdded: 0, capped: 0, backfilled: 0 };

  let versionsAdded = 0;
  let capped = 0;
  let backfilled = 0;
  const cappedParents = new Set<string>();

  if (parent.followStored && parent.fetched.size > 0) {
    const candidateParentIds = [
      ...new Set(
        steps
          .map(({ doc }) => doc.vorgang_id)
          .filter((id) => parent.fetched.has(id)),
      ),
    ];
    if (candidateParentIds.length) {
      const existingParents = new Set(
        (await listExistingProceedingApiIds(tx, candidateParentIds)).map(
          ({ apiId }) => apiId,
        ),
      );
      const toBackfill: StoredDoc[] = [];
      for (const apiId of candidateParentIds) {
        if (!existingParents.has(apiId)) {
          const converted = parent.fetched.get(apiId);
          if (converted) toBackfill.push(converted);
        }
      }
      if (toBackfill.length) {
        const outcome = await storeProceedingPage(
          tx,
          runId,
          toBackfill,
          parent.cap,
        );
        versionsAdded += outcome.versionsAdded;
        backfilled += toBackfill.length - outcome.capped;
        for (const id of outcome.cappedIds) cappedParents.add(id);
      }
    }
  }

  const keptSteps: StoredStep[] = [];
  const candidateRows: Parameters<typeof upsertDipCandidates>[1] = [];
  for (const item of steps) {
    if (cappedParents.has(item.doc.vorgang_id)) {
      capped += 1;
      candidateRows.push({
        runId,
        itemIndex: item.index,
        metadata: { endpoint: STEPS_ENDPOINT, id: item.doc.id },
        errors: [],
      });
      continue;
    }
    keptSteps.push(item);
  }

  const { outcomes, embeddingSpecs } = await captureStepVersions(
    tx,
    runId,
    keptSteps,
    parent.electoralTerm,
  );

  const activeSteps = keptSteps.filter(
    (item) => outcomes.get(item)!.status !== "duplicate",
  );
  const previousRefs = activeSteps.length
    ? await findDocumentReferencesBySteps(
        tx,
        activeSteps.map(({ doc }) => doc.id),
      )
    : new Map<
        string,
        {
          stepApiId: string;
          referenceId: string;
          documentNumber: string;
          pdfUrl: string | null;
          documentDate: Date | null;
        }
      >();

  const refRows: Parameters<typeof upsertDocumentReferences>[1] = [];
  const discoveryRows: Parameters<typeof insertParliamentaryDiscoveries>[1] =
    [];
  const jobSpecs: Parameters<typeof enqueueJobsBatch>[1] = [...embeddingSpecs];

  for (const item of activeSteps) {
    const outcome = outcomes.get(item)!;
    if (outcome.status === "added") versionsAdded += 1;
    const { doc, fundstelleRest, index } = item;
    const refDocumentDate = new Date(doc.fundstelle.datum);
    const pdfUrl = doc.fundstelle.pdf_url ?? null;
    const previousRef = previousRefs.get(doc.id);
    refRows.push({
      stepApiId: doc.id,
      proceedingApiId: doc.vorgang_id,
      referenceId: doc.fundstelle.id,
      documentNumber: doc.fundstelle.dokumentnummer,
      pdfUrl,
      documentDate: refDocumentDate,
      metadata: fundstelleRest as Prisma.InputJsonValue,
    });
    const refChanged =
      !previousRef ||
      previousRef.referenceId !== doc.fundstelle.id ||
      previousRef.documentNumber !== doc.fundstelle.dokumentnummer ||
      previousRef.pdfUrl !== pdfUrl ||
      previousRef.documentDate?.getTime() !== refDocumentDate.getTime();
    previousRefs.set(doc.id, {
      stepApiId: doc.id,
      referenceId: doc.fundstelle.id,
      documentNumber: doc.fundstelle.dokumentnummer,
      pdfUrl,
      documentDate: refDocumentDate,
    });
    if (refChanged && isHotDocument(refDocumentDate, parent.now)) {
      jobSpecs.push(
        documentProcessingIdentity({
          runId,
          itemIndex: index,
          electoralTerm: parent.electoralTerm,
          stepApiId: doc.id,
          referenceId: doc.fundstelle.id,
          pdfUrl,
          documentDate: refDocumentDate,
        }),
      );
    }
    candidateRows.push({
      runId,
      itemIndex: index,
      metadata: { endpoint: STEPS_ENDPOINT, id: doc.id },
      errors: [],
    });
    discoveryRows.push({
      runId,
      entity: "vorgangsposition",
      apiId: doc.id,
    });
  }

  if (refRows.length) await upsertDocumentReferences(tx, refRows);
  if (jobSpecs.length) await enqueueJobsBatch(tx, jobSpecs);
  if (candidateRows.length) await upsertDipCandidates(tx, candidateRows);
  if (discoveryRows.length)
    await insertParliamentaryDiscoveries(tx, discoveryRows);

  return { versionsAdded, capped, backfilled };
}

export async function collectSteps(
  prisma: PrismaClient,
  options: CollectStepsOptions,
): Promise<CollectStepsResult> {
  const now = options.now ?? new Date();
  const stepLockKey = `dip:${STEPS_ENDPOINT}:${options.electoralTerm}`;
  // A stored-proceeding run only needs steps for the stored parent set;
  // querying by parent avoids paginating every step in the term.
  const vorgangIds = options.scopeToStoredProceedings
    ? (await listProceedingApiIdsByTerm(prisma, options.electoralTerm)).map(
        ({ apiId }) => apiId,
      )
    : undefined;
  return collectDipPages(
    prisma,
    STEPS_ENDPOINT,
    {
      ...options,
      vorgangIds,
    },
    async (documents, firstIndex, runId) => {
      const kept: StoredStep[] = [];
      const invalidDocs: { index: number; error: string; id: string | null }[] =
        [];
      for (const [offset, input] of documents.entries()) {
        const converted = toStoredStep(input, firstIndex + offset);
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
          kept.push(converted);
        }
      }
      const fetchedParents = new Map<string, StoredDoc>();
      if (options.followStoredParents && options.fetchVorgang) {
        const missing = new Map<string, number>();
        for (const { doc, index } of kept)
          if (!missing.has(doc.vorgang_id))
            missing.set(doc.vorgang_id, -index - 1);
        const existing = await listExistingProceedingApiIds(prisma, [
          ...missing.keys(),
        ]);
        for (const { apiId } of existing) missing.delete(apiId);
        const entries = [...missing.entries()];
        const fetchVorgang = options.fetchVorgang;
        await mapConcurrent(
          entries,
          DIP_PARENT_FETCH_CONCURRENCY,
          async ([apiId, index]) => {
            // Parent context is optional: one missing, rate-limited or
            // bot-challenged parent must not fail the whole step run. The
            // step is still stored with its unresolved parent id.
            let fetched: unknown;
            try {
              fetched = await fetchVorgang(apiId);
            } catch {
              return;
            }
            if (fetched === null) return;
            const converted = toStored(fetched, index);
            if (!("error" in converted) && converted.doc.id === apiId)
              fetchedParents.set(apiId, converted);
          },
        );
      }
      if (invalidDocs.length) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${stepLockKey}, 0))`;
          await upsertDipCandidates(
            tx,
            invalidDocs.map(({ index, error, id }) => ({
              runId,
              itemIndex: index,
              metadata: { endpoint: STEPS_ENDPOINT, id },
              errors: [error],
            })),
          );
        });
      }
      const parentLockKeys = [
        ...new Set(
          [...fetchedParents.values()].map(
            ({ doc }) => `dip:${VORGANG_ENDPOINT}:${doc.wahlperiode}`,
          ),
        ),
      ].sort();
      const counts = { versionsAdded: 0, capped: 0, backfilled: 0 };
      for (let i = 0; i < kept.length; i += PAGE_WRITE_BATCH_SIZE) {
        const batch = await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${stepLockKey}, 0))`;
            // Lock every backfilled parent's actual electoral term in sorted
            // order so cross-term backfills serialize cleanly with `/vorgang`
            // writers without deadlocking.
            for (const lockKey of parentLockKeys) {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
            }
            return storeStepsPage(
              tx,
              runId,
              kept.slice(i, i + PAGE_WRITE_BATCH_SIZE),
              {
                followStored: options.followStoredParents ?? false,
                cap: options.proceedingCap,
                fetched: fetchedParents,
                electoralTerm: options.electoralTerm,
                now,
              },
            );
          },
          { timeout: 30_000 },
        );
        counts.versionsAdded += batch.versionsAdded;
        counts.capped += batch.capped;
        counts.backfilled += batch.backfilled;
      }
      let maxObserved: Date | null = null;
      for (const { doc } of kept) {
        const observed = new Date(doc.aktualisiert);
        if (!maxObserved || observed > maxObserved) maxObserved = observed;
      }
      return {
        valid: kept.length,
        invalid: invalidDocs.length,
        stored: kept.length - counts.capped,
        ...counts,
        maxObserved,
      };
    },
  );
}

// Live page fetcher for operational use (tests inject fakes). Single-item
// parent/step retrieval reuses the same auth and filter conventions.
export function liveStepsFetcher(apiKey: string): {
  fetchPage: CollectStepsOptions["fetchPage"];
  fetchVorgang: NonNullable<CollectStepsOptions["fetchVorgang"]>;
} {
  const headers = { Authorization: `ApiKey ${apiKey}` };
  return {
    fetchPage: async ({
      wahlperiode,
      aktualisiertStart,
      aktualisiertEnd,
      cursor,
      vorgangIds,
    }) => {
      const query = new URLSearchParams({ format: "json" });
      query.set("f.wahlperiode", String(wahlperiode));
      for (const id of vorgangIds ?? []) query.append("f.vorgang", id);
      if (aktualisiertStart)
        query.set("f.aktualisiert.start", aktualisiertStart);
      if (aktualisiertEnd) query.set("f.aktualisiert.end", aktualisiertEnd);
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(
        `${DIP_API_BASE_URL}/vorgangsposition?${query}`,
        { headers },
      );
      if (response.status === 429)
        throw new RateLimitedError(
          "DIP /vorgangsposition responded 429",
          parseRetryAfterMs(response.headers.get("retry-after")) ?? 60_000,
        );
      if (!response.ok) {
        const message = `DIP /vorgangsposition responded ${response.status}`;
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
        throw new Error("DIP /vorgangsposition returned an unexpected payload");
      return {
        documents: body.documents,
        cursor: body.cursor,
        numFound: body.numFound ?? 0,
      };
    },
    fetchVorgang: async (id: string) => {
      const response = await fetch(
        `${DIP_API_BASE_URL}/vorgang/${id}?format=json`,
        { headers },
      );
      if (response.status === 404) return null;
      if (response.status === 429)
        throw new RateLimitedError(
          `DIP /vorgang/${id} responded 429`,
          parseRetryAfterMs(response.headers.get("retry-after")) ?? 60_000,
        );
      if (!response.ok) {
        const message = `DIP /vorgang/${id} responded ${response.status}`;
        if (response.status >= 400 && response.status < 500)
          throw new TerminalPageError(message);
        throw new Error(message);
      }
      return (await response.json()) as unknown;
    },
  };
}
