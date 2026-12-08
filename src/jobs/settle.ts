import type { PrismaClient } from "../generated/prisma/client";
import { qualifiedTable } from "../db";
import type { ClaimedJob } from "./claim";
import { RateLimitedError, backoffMs, isExhausting } from "./policy";

export async function completeJobs(
  prisma: PrismaClient,
  jobs: Pick<ClaimedJob, "id" | "attempts">[],
  workerId: string,
): Promise<Set<string>> {
  if (!jobs.length) return new Set();
  const jobsTable = qualifiedTable("processing_jobs");
  const attemptsTable = qualifiedTable("job_attempts");
  const ids = jobs.map((job) => job.id);
  const attempts = jobs.map((job) => job.attempts);
  const rows = (await prisma.$queryRawUnsafe(
    `WITH done AS (
      UPDATE ${jobsTable} AS j
      SET status = 'succeeded', last_error = NULL, updated_at = now()
      FROM unnest($1::uuid[], $2::int[]) AS t(id, attempts)
      WHERE j.id = t.id
        AND j.status = 'claimed'
        AND j.attempts = t.attempts
        AND j.claimed_by = $3
      RETURNING j.id, j.attempts
    ),
    log AS (
      UPDATE ${attemptsTable} AS a
      SET finished_at = now(), outcome = 'succeeded', worker_id = $3
      FROM done
      WHERE a.job_id = done.id AND a.attempt_no = done.attempts
    )
    SELECT id FROM done`,
    ids,
    attempts,
    workerId,
  )) as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

export async function completeJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  workerId: string,
) {
  const settled = await completeJobs(prisma, [job], workerId);
  return settled.has(job.id);
}

// Atomically returns claimed jobs that were never attempted (for example,
// siblings in a batch whose provider call hit a rate limit or outage) without
// consuming their retry budget.
export async function releaseClaimedJobs(
  prisma: PrismaClient,
  jobs: Pick<ClaimedJob, "id" | "attempts">[],
  workerId: string,
): Promise<number> {
  if (!jobs.length) return 0;
  const jobsTable = qualifiedTable("processing_jobs");
  const attemptsTable = qualifiedTable("job_attempts");
  const jobStatusType = qualifiedTable("JobStatus");
  const ids = jobs.map((job) => job.id);
  const attempts = jobs.map((job) => job.attempts);
  const rows = (await prisma.$queryRawUnsafe(
    `WITH released AS (
      UPDATE ${jobsTable} AS j
      SET status = (CASE WHEN j.attempts > 1 THEN 'retrying' ELSE 'pending' END)::${jobStatusType},
          attempts = j.attempts - 1,
          claimed_at = NULL,
          claimed_by = NULL,
          lease_expires_at = NULL,
          updated_at = now()
      FROM unnest($1::uuid[], $2::int[]) AS t(id, attempts)
      WHERE j.id = t.id
        AND j.status = 'claimed'
        AND j.attempts = t.attempts
        AND j.claimed_by = $3
      RETURNING j.id, t.attempts AS released_attempt
    ),
    deleted AS (
      DELETE FROM ${attemptsTable} AS a
      USING released
      WHERE a.job_id = released.id AND a.attempt_no = released.released_attempt
    )
    SELECT id FROM released`,
    ids,
    attempts,
    workerId,
  )) as { id: string }[];
  return rows.length;
}

type FailOptions = {
  retryAfterMs?: number;
};

export async function failJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  workerId: string,
  error: Error,
  options: FailOptions = {},
) {
  const retryAfterMs =
    options.retryAfterMs ??
    (error instanceof RateLimitedError ? error.retryAfterMs : undefined);
  const exhausted = isExhausting(job, error);
  const nextAttemptAt = exhausted
    ? null
    : new Date(Date.now() + (retryAfterMs ?? backoffMs(job.attempts)));
  const message = error.message.slice(0, 2000);
  const jobsTable = qualifiedTable("processing_jobs");
  const attemptsTable = qualifiedTable("job_attempts");
  const jobStatusType = qualifiedTable("JobStatus");
  const rows = (await prisma.$queryRawUnsafe(
    `WITH failed AS (
      UPDATE ${jobsTable}
      SET status = (CASE WHEN $5 THEN 'exhausted' ELSE 'retrying' END)::${jobStatusType},
          next_attempt_at = COALESCE($6::timestamptz, next_attempt_at),
          last_error = $4,
          updated_at = now()
      WHERE id = $1::uuid
        AND status = 'claimed'
        AND attempts = $2
        AND claimed_by = $3
      RETURNING id, attempts
    ),
    log AS (
      UPDATE ${attemptsTable} AS a
      SET finished_at = now(),
          outcome = CASE WHEN $5 THEN 'exhausted' ELSE 'retrying' END,
          error = $4,
          worker_id = $3
      FROM failed
      WHERE a.job_id = failed.id AND a.attempt_no = failed.attempts
    )
    SELECT id FROM failed`,
    job.id,
    job.attempts,
    workerId,
    message,
    exhausted,
    nextAttemptAt,
  )) as { id: string }[];
  const settled = rows.length > 0;
  return {
    stale: !settled,
    exhausted: settled && exhausted,
    nextAttemptAt: settled ? nextAttemptAt : null,
  };
}
