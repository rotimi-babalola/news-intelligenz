import type { PrismaClient } from "../generated/prisma/client";
import { claimJobs, type ClaimFilter, type ClaimedJob } from "./claim";
import { requeueStaleClaims } from "./recovery";
import {
  completeJob,
  completeJobs,
  failJob,
  releaseClaimedJobs,
} from "./settle";

// One settled job's whole life in one value. A handler returns to succeed and
// throws to fail with the job's retry and backoff semantics; it never settles
// the job itself. Data a handler returns rides on the success outcome.
export type JobOutcome<T extends object = Record<never, never>> =
  | ({ status: "succeeded"; jobId: string } & Omit<T, "status" | "jobId">)
  | { status: "retrying" | "exhausted" | "stale"; jobId: string };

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

async function settleClaimedJob<T extends object>(
  prisma: PrismaClient,
  job: ClaimedJob,
  workerId: string,
  handler: (job: ClaimedJob) => Promise<T | void>,
  options: RunOptions,
): Promise<JobOutcome<T>> {
  try {
    const result = await handler(job);
    if (!(await completeJob(prisma, job, workerId)))
      return { status: "stale", jobId: job.id };
    return { status: "succeeded", jobId: job.id, ...(result ?? ({} as T)) };
  } catch (error) {
    const failure =
      error instanceof Error
        ? error
        : new Error(options.failureMessage ?? "Job processing failed");
    const { exhausted, stale } = await failJob(prisma, job, workerId, failure);
    if (exhausted) await options.onExhausted?.(job, failure);
    return {
      status: stale ? "stale" : exhausted ? "exhausted" : "retrying",
      jobId: job.id,
    };
  }
}

// One worker pass: reclaim expired leases, then claim and settle ready jobs
// until none remain claimable or the limit is reached. Claim, settlement and
// the outcome union live here, so every worker only supplies a filter and a
// handler.
export async function runJobs<T extends object = Record<never, never>>(
  prisma: PrismaClient,
  workerId: string,
  filter: ClaimFilter,
  handler: (job: ClaimedJob) => Promise<T | void>,
  options: RunOptions = {},
): Promise<JobOutcome<T>[]> {
  await requeueStaleClaims(prisma);
  const outcomes: JobOutcome<T>[] = [];
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  if (concurrency === 1) {
    while (options.limit === undefined || outcomes.length < options.limit) {
      const [job] = await claimJobs(prisma, workerId, 1, undefined, filter, {
        skipExhaustCheck: true,
      });
      if (!job) break;
      const outcome = await settleClaimedJob(
        prisma,
        job,
        workerId,
        handler,
        options,
      );
      outcomes.push(outcome);
      if (options.stopWhen?.(outcome)) break;
    }
    return outcomes;
  }

  let claimedTotal = 0;
  let stopped = false;
  let drained = false;
  const queue: ClaimedJob[] = [];
  let refillPromise: Promise<void> | null = null;

  const refill = async () => {
    if (stopped || drained) return;
    const remaining =
      options.limit === undefined
        ? concurrency
        : Math.min(concurrency, options.limit - claimedTotal);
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
    queue.push(...batch);
  };

  const nextJob = async (): Promise<ClaimedJob | undefined> => {
    while (!queue.length && !stopped && !drained) {
      refillPromise ??= refill().finally(() => {
        refillPromise = null;
      });
      await refillPromise;
    }
    if (stopped) return undefined;
    return queue.shift();
  };

  const worker = async () => {
    for (;;) {
      const job = await nextJob();
      if (!job) return;
      const outcome = await settleClaimedJob(
        prisma,
        job,
        workerId,
        handler,
        options,
      );
      outcomes.push(outcome);
      if (options.stopWhen?.(outcome)) stopped = true;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (queue.length) await releaseClaimedJobs(prisma, queue, workerId);
  return outcomes;
}

export type BatchJobSettlement<T extends object = Record<never, never>> =
  | { status: "succeeded"; job: ClaimedJob; data?: T }
  | { status: "failed"; job: ClaimedJob; error: Error }
  | { status: "release"; job: ClaimedJob };

type RunBatchOptions = RunOptions & {
  batchSize: number;
};

// Batch-native worker pass: claims up to `batchSize` ready jobs per worker slot,
// invokes the batch handler, and settles successes, failures, and unattempted
// releases in bulk through the shared runner.
export async function runJobBatches<T extends object = Record<never, never>>(
  prisma: PrismaClient,
  workerId: string,
  filter: ClaimFilter,
  handler: (jobs: ClaimedJob[]) => Promise<BatchJobSettlement<T>[]>,
  options: RunBatchOptions,
): Promise<JobOutcome<T>[]> {
  await requeueStaleClaims(prisma);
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

      const succeeded = settlements.filter(
        (
          item,
        ): item is Extract<BatchJobSettlement<T>, { status: "succeeded" }> =>
          item.status === "succeeded",
      );
      const failed = settlements.filter(
        (item): item is Extract<BatchJobSettlement<T>, { status: "failed" }> =>
          item.status === "failed",
      );
      const released = settlements.filter(
        (item): item is Extract<BatchJobSettlement<T>, { status: "release" }> =>
          item.status === "release",
      );

      if (released.length) {
        await releaseClaimedJobs(
          prisma,
          released.map((item) => item.job),
          workerId,
        );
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
        const outcome: JobOutcome<T> = {
          status: stale ? "stale" : exhausted ? "exhausted" : "retrying",
          jobId: item.job.id,
        };
        outcomes.push(outcome);
        if (options.stopWhen?.(outcome)) stopped = true;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return outcomes;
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
