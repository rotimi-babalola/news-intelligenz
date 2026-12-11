import type { PrismaClient } from "../generated/prisma/client";
import { claimJobs, type ClaimFilter, type ClaimedJob } from "./claim";
import { PermanentJobError } from "./policy";
import { requeueStaleClaims } from "./recovery";
import { completeJobs, failJob, releaseClaimedJobs } from "./settle";

// One settled job's whole life in one value. A handler returns to succeed and
// throws to fail with the job's retry and backoff semantics; it never settles
// the job itself. Data a handler returns rides on the success outcome.
type JobOutcome<T extends object = Record<never, never>> =
  | ({ status: "succeeded"; jobId: string } & Omit<T, "status" | "jobId">)
  | { status: "retrying"; jobId: string; error: string }
  | {
      status: "exhausted";
      jobId: string;
      error: string;
      permanent: boolean;
    }
  | { status: "stale"; jobId: string };

type RunOptions = {
  limit?: number;
  concurrency?: number;
  failureMessage?: string;
  // Ends the pass on the first outcome that satisfies it, so a caller that
  // must not keep claiming after a particular result (a provider outage) can
  // stop without giving up the batched pass for every other result.
  stopWhen?: (outcome: JobOutcome) => boolean;
  onExhausted?: (job: ClaimedJob, error: Error) => Promise<void> | void;
};

export type BatchJobSettlement<T extends object = Record<never, never>> =
  | { status: "succeeded"; job: ClaimedJob; data?: T }
  | { status: "failed"; job: ClaimedJob; error: Error }
  | { status: "release"; job: ClaimedJob };

type RunBatchOptions = RunOptions & {
  batchSize: number;
};

// Batch-native worker pass: reclaims expired leases once, then claims up to
// `batchSize` ready jobs per worker slot, invokes the batch handler, and
// settles successes, failures, and unattempted releases in bulk. Any claimed
// job omitted by the handler is released so leases never leak.
export async function runJobBatches<T extends object = Record<never, never>>(
  prisma: PrismaClient,
  workerId: string,
  filter: ClaimFilter,
  handler: (jobs: ClaimedJob[]) => Promise<BatchJobSettlement<T>[]>,
  options: RunBatchOptions,
): Promise<JobOutcome<T>[]> {
  await requeueStaleClaims(prisma);
  if (options.limit !== undefined && options.limit <= 0) return [];
  const outcomes: JobOutcome<T>[] = [];
  const batchSize = Math.max(1, Math.floor(options.batchSize));
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  let claimedTotal = 0;
  let stopped = false;
  let drained = false;
  let claimLock: Promise<void> = Promise.resolve();

  const claimNextBatch = async (): Promise<ClaimedJob[]> => {
    let result: ClaimedJob[] = [];
    const run = async () => {
      if (stopped || drained) return;
      const remaining =
        options.limit === undefined
          ? batchSize
          : Math.min(batchSize, options.limit - claimedTotal);
      if (remaining <= 0) {
        drained = true;
        return;
      }
      const batch = await claimJobs(
        prisma,
        workerId,
        remaining,
        undefined,
        filter,
        { skipExhaustCheck: true },
      );
      if (!batch.length) {
        drained = true;
        return;
      }
      claimedTotal += batch.length;
      result = batch;
    };
    const next = claimLock.then(run, run);
    claimLock = next;
    await next;
    return result;
  };

  const worker = async () => {
    for (;;) {
      const batch = await claimNextBatch();
      if (!batch.length) return;
      let settlements: BatchJobSettlement<T>[];
      try {
        settlements = await handler(batch);
      } catch (error) {
        const failure =
          error instanceof Error
            ? error
            : new Error(options.failureMessage ?? "Job processing failed");
        const [first, ...rest] = batch;
        settlements = [
          { status: "failed", job: first!, error: failure },
          ...rest.map((job) => ({ status: "release" as const, job })),
        ];
      }

      const succeeded: Extract<
        BatchJobSettlement<T>,
        { status: "succeeded" }
      >[] = [];
      const failed: Extract<BatchJobSettlement<T>, { status: "failed" }>[] = [];
      const released: ClaimedJob[] = [];
      const accountedIds = new Set<string>();
      for (const item of settlements) {
        accountedIds.add(item.job.id);
        if (item.status === "succeeded") succeeded.push(item);
        else if (item.status === "failed") failed.push(item);
        else released.push(item.job);
      }
      for (const job of batch) {
        if (!accountedIds.has(job.id)) released.push(job);
      }

      if (released.length) {
        await releaseClaimedJobs(prisma, released, workerId);
      }

      if (succeeded.length) {
        const completedIds = await completeJobs(
          prisma,
          succeeded.map((item) => item.job),
          workerId,
        );
        for (const item of succeeded) {
          const outcome: JobOutcome<T> = completedIds.has(item.job.id)
            ? {
                status: "succeeded",
                jobId: item.job.id,
                ...(item.data ?? ({} as T)),
              }
            : { status: "stale", jobId: item.job.id };
          outcomes.push(outcome);
          if (options.stopWhen?.(outcome)) stopped = true;
        }
      }

      for (const item of failed) {
        const { exhausted, stale } = await failJob(
          prisma,
          item.job,
          workerId,
          item.error,
        );
        if (exhausted) await options.onExhausted?.(item.job, item.error);
        const outcome: JobOutcome<T> = stale
          ? { status: "stale", jobId: item.job.id }
          : exhausted
            ? {
                status: "exhausted",
                jobId: item.job.id,
                error: item.error.message,
                permanent: item.error instanceof PermanentJobError,
              }
            : {
                status: "retrying",
                jobId: item.job.id,
                error: item.error.message,
              };
        outcomes.push(outcome);
        if (options.stopWhen?.(outcome)) stopped = true;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return outcomes;
}

// One worker pass: reclaim expired leases, then claim and settle ready jobs
// until none remain claimable or the limit is reached. Claim, settlement and
// the outcome union live here, so every worker only supplies a filter and a
// handler.
export function runJobs<T extends object = Record<never, never>>(
  prisma: PrismaClient,
  workerId: string,
  filter: ClaimFilter,
  handler: (job: ClaimedJob) => Promise<T | void>,
  options: RunOptions = {},
): Promise<JobOutcome<T>[]> {
  return runJobBatches(
    prisma,
    workerId,
    filter,
    async ([job]) => {
      try {
        const data = await handler(job!);
        return [
          {
            status: "succeeded",
            job: job!,
            ...(data !== undefined ? { data } : {}),
          },
        ];
      } catch (error) {
        const failure =
          error instanceof Error
            ? error
            : new Error(options.failureMessage ?? "Job processing failed");
        return [{ status: "failed", job: job!, error: failure }];
      }
    },
    { ...options, batchSize: 1 },
  );
}

export async function runNextJob<T extends object = Record<never, never>>(
  prisma: PrismaClient,
  workerId: string,
  filter: ClaimFilter,
  handler: (job: ClaimedJob) => Promise<T | void>,
  options: RunOptions = {},
): Promise<JobOutcome<T> | { status: "empty" }> {
  const [outcome] = await runJobs(prisma, workerId, filter, handler, {
    ...options,
    limit: 1,
  });
  return outcome ?? { status: "empty" };
}
