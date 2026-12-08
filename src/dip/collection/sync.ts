import type { PrismaClient } from "../../generated/prisma/client";
import { DIP_SYNC_CONCURRENCY, SYNC_OVERLAP_MS } from "../constants";
import { findDipCheckpoint } from "../db/index";
import { collectSteps } from "./steps";
import type { FetchStepPage, FetchVorgang } from "./types";
import { collectVorgang } from "./proceedings";
import type { FetchVorgangPage } from "./proceedings";

type SyncEndpoint = "/vorgang" | "/vorgangsposition";

type SyncWindow = {
  start?: Date | undefined;
  end: Date;
};

// Baseline (no checkpoint) imports without an aktualisiert start filter; later
// scans start six hours before successful progress and end at the fixed now.
export function resolveSyncWindow(
  updatedThrough: Date | null,
  now: Date,
): SyncWindow {
  if (!updatedThrough) return { start: undefined, end: new Date(now) };
  return {
    start: new Date(updatedThrough.getTime() - SYNC_OVERLAP_MS),
    end: new Date(now),
  };
}

type SyncDipEndpointOptions = {
  runId: string;
  electoralTerm: number;
  now?: Date;
  proceedingCap?: number;
  followStoredParents?: boolean;
  scopeToStoredProceedings?: boolean;
  retryDelayMs?: (attempt: number, error: unknown) => number;
  // Operator-selected recovery/backfill window, used verbatim instead of the
  // checkpoint-derived window. The checkpoint still only moves forward.
  window?: { start?: Date; end: Date };
  fetchPage: FetchVorgangPage | FetchStepPage;
  fetchVorgang?: FetchVorgang;
};

// Single endpoint/term incremental scan. Reads the durable checkpoint,
// derives the fixed window, and delegates to the existing page collector,
// which advances the checkpoint only after all pages are durably stored.
// Callers pass Date objects; fetchers send explicit-offset ISO strings.
export async function syncDipEndpoint(
  prisma: PrismaClient,
  endpoint: SyncEndpoint,
  options: SyncDipEndpointOptions,
) {
  const now = options.now ?? new Date();
  const checkpoint = await findDipCheckpoint(
    prisma,
    endpoint,
    options.electoralTerm,
  );
  const window =
    options.window ??
    resolveSyncWindow(checkpoint?.updatedThrough ?? null, now);
  const common = {
    runId: options.runId,
    electoralTerm: options.electoralTerm,
    updatedFrom: window.start,
    updatedTo: window.end,
    proceedingCap: options.proceedingCap,
    retryDelayMs: options.retryDelayMs,
  };
  const result =
    endpoint === "/vorgang"
      ? await collectVorgang(prisma, {
          ...common,
          fetchPage: options.fetchPage,
        })
      : await collectSteps(prisma, {
          ...common,
          now,
          followStoredParents: options.followStoredParents,
          scopeToStoredProceedings: options.scopeToStoredProceedings,
          fetchPage: options.fetchPage,
          fetchVorgang: options.fetchVorgang,
        });
  return { window, result };
}

type TermSyncCompleted = {
  endpoint: SyncEndpoint;
  electoralTerm: number;
  window: SyncWindow;
  result:
    | Awaited<ReturnType<typeof collectVorgang>>
    | Awaited<ReturnType<typeof collectSteps>>;
};

type TermSyncFailure = {
  endpoint: SyncEndpoint;
  electoralTerm: number;
  error: string;
};

type TermsSyncOutcome = {
  completed: TermSyncCompleted[];
  failed: TermSyncFailure[];
};

type SyncDipTermsOptions = {
  // Explicit term list only; historical terms are never auto-imported. A term
  // without a checkpoint gets a baseline import, the rest get overlap scans.
  terms: number[];
  endpoints?: SyncEndpoint[];
  runIdFor: (endpoint: SyncEndpoint, electoralTerm: number) => string;
  now?: Date;
  proceedingCap?: number;
  followStoredParents?: boolean;
  scopeToStoredProceedings?: boolean;
  concurrency?: number;
  retryDelayMs?: (attempt: number, error: unknown) => number;
  // Operator-selected recovery/backfill window applied to every listed scope.
  window?: SyncWindow;
  fetchVorgangPage: FetchVorgangPage;
  fetchStepPage: FetchStepPage;
  fetchVorgang?: FetchVorgang;
};

// Multi-term scan. Independent (term, endpoint) scopes run concurrently with
// bounded concurrency; every listed scope is attempted even when a sibling
// fails, and results preserve the caller's deterministic scope order.
export async function syncDipTerms(
  prisma: PrismaClient,
  options: SyncDipTermsOptions,
): Promise<TermsSyncOutcome> {
  const endpoints =
    options.endpoints ?? (["/vorgang", "/vorgangsposition"] as SyncEndpoint[]);
  const uniqueTerms = [...new Set(options.terms)];
  const now = options.now ?? new Date();
  const concurrency = Math.max(
    1,
    Math.floor(options.concurrency ?? DIP_SYNC_CONCURRENCY),
  );
  const coupleEndpoints = Boolean(
    options.followStoredParents || options.scopeToStoredProceedings,
  );

  type ScopeResult =
    | { ok: true; value: TermSyncCompleted }
    | { ok: false; value: TermSyncFailure };

  const runScope = async (
    electoralTerm: number,
    endpoint: SyncEndpoint,
  ): Promise<ScopeResult> => {
    try {
      const { window, result } = await syncDipEndpoint(prisma, endpoint, {
        runId: options.runIdFor(endpoint, electoralTerm),
        electoralTerm,
        now,
        proceedingCap: options.proceedingCap,
        followStoredParents: options.followStoredParents,
        scopeToStoredProceedings: options.scopeToStoredProceedings,
        retryDelayMs: options.retryDelayMs,
        window: options.window,
        fetchPage:
          endpoint === "/vorgang"
            ? options.fetchVorgangPage
            : options.fetchStepPage,
        fetchVorgang: options.fetchVorgang,
      });
      return { ok: true, value: { endpoint, electoralTerm, window, result } };
    } catch (error) {
      return {
        ok: false,
        value: {
          endpoint,
          electoralTerm,
          error:
            error instanceof Error ? error.message.slice(0, 2000) : "unknown",
        },
      };
    }
  };

  let results: ScopeResult[];
  if (coupleEndpoints) {
    // When steps depend on stored parents for their term, run endpoints in
    // order per term while still running distinct terms concurrently.
    const perTerm = new Array<ScopeResult[]>(uniqueTerms.length);
    let nextTerm = 0;
    const workers = Math.min(concurrency, uniqueTerms.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const index = nextTerm++;
          if (index >= uniqueTerms.length) return;
          const electoralTerm = uniqueTerms[index]!;
          const termResults: ScopeResult[] = [];
          for (const endpoint of endpoints) {
            termResults.push(await runScope(electoralTerm, endpoint));
          }
          perTerm[index] = termResults;
        }
      }),
    );
    results = perTerm.flat();
  } else {
    const scopes = uniqueTerms.flatMap((electoralTerm) =>
      endpoints.map((endpoint) => ({ electoralTerm, endpoint })),
    );
    results = new Array<ScopeResult>(scopes.length);
    let nextScope = 0;
    const workers = Math.min(concurrency, scopes.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const index = nextScope++;
          if (index >= scopes.length) return;
          const { electoralTerm, endpoint } = scopes[index]!;
          results[index] = await runScope(electoralTerm, endpoint);
        }
      }),
    );
  }

  const outcome: TermsSyncOutcome = { completed: [], failed: [] };
  for (const item of results) {
    if (item.ok) outcome.completed.push(item.value);
    else outcome.failed.push(item.value);
  }
  return outcome;
}
