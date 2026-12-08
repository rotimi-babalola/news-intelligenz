import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { qualifiedTable } from "../db";
import { LEASE_MS_DEFAULT } from "./policy";
import type { SourceKind } from "./refs";

export type ClaimedJob = {
  id: string;
  dedupeKey: string;
  sourceKind: SourceKind;
  sourceKey: string;
  sourceScope: unknown;
  runId: string;
  itemIndex: number | null;
  operation: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  priority: number;
};

export type ClaimFilter = {
  runId?: string;
  jobId?: string;
  excludeSourceKind?: SourceKind;
  operation?: string | string[];
  payloadModel?: string;
  includeModelLess?: boolean;
};

// A claim whose lease expired with the budget spent is exhausted here, so a
// crashed final attempt never exceeds max_attempts.
export function exhaustExpiredClaimsCte() {
  const jobs = qualifiedTable("processing_jobs");
  const attempts = qualifiedTable("job_attempts");
  return `expired AS (
    UPDATE ${jobs} SET status = 'exhausted',
      last_error = 'Lease expired after maximum attempts', updated_at = now()
    WHERE status = 'claimed' AND lease_expires_at <= now()
      AND attempts >= max_attempts
    RETURNING id, attempts
  ),
  exhausted_log AS (
    UPDATE ${attempts} AS log SET finished_at = now(),
      outcome = 'exhausted', error = 'Lease expired after maximum attempts'
    FROM expired WHERE log.job_id = expired.id
      AND log.attempt_no = expired.attempts AND log.finished_at IS NULL
  )`;
}

async function exhaustExpiredClaims(
  tx: PrismaClient | Prisma.TransactionClient,
) {
  await tx.$executeRawUnsafe(`WITH ${exhaustExpiredClaimsCte()} SELECT 1`);
}

function buildFilterClause(filter: ClaimFilter, params: unknown[]) {
  let filterClause = "";
  if (filter.runId) {
    params.push(filter.runId);
    filterClause += ` AND run_id = $${params.length}`;
  }
  if (filter.jobId) {
    params.push(filter.jobId);
    filterClause += ` AND id = $${params.length}::uuid`;
  }
  if (filter.excludeSourceKind) {
    params.push(filter.excludeSourceKind);
    filterClause += ` AND source_kind <> $${params.length}`;
  }
  if (filter.operation) {
    params.push(filter.operation);
    filterClause += Array.isArray(filter.operation)
      ? ` AND operation = ANY($${params.length}::text[])`
      : ` AND operation = $${params.length}`;
  }
  if (filter.payloadModel) {
    params.push(filter.payloadModel);
    filterClause +=
      filter.includeModelLess === false
        ? ` AND payload->>'model' = $${params.length}`
        : ` AND (payload->>'model' IS NULL OR payload->>'model' = $${params.length})`;
  }
  return filterClause;
}

// Single-statement atomic batch claim: locks up to `count` ready (or expired)
// rows, updates them to claimed, closes any prior unfinished attempt log as
// abandoned, and inserts the new job_attempts rows in one database round trip.
// Ready and reclaimable work stay in separate ordered tries so the partial
// claim index serves the hot path without bitmap-sorting the whole ready set.
function claimBatchSql(available: string, filterClause: string) {
  const jobsTable = qualifiedTable("processing_jobs");
  const attemptsTable = qualifiedTable("job_attempts");
  return `WITH picked AS (
    SELECT id FROM ${jobsTable}
    WHERE next_attempt_at <= now() AND attempts < max_attempts ${filterClause} AND ${available}
    ORDER BY priority DESC, next_attempt_at ASC, created_at ASC
    LIMIT $3
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE ${jobsTable} AS j SET
      status = 'claimed',
      claimed_at = now(),
      claimed_by = $1,
      lease_expires_at = now() + make_interval(secs => $2),
      attempts = j.attempts + 1,
      updated_at = now()
    FROM picked
    WHERE j.id = picked.id
    RETURNING j.id, j.dedupe_key AS "dedupeKey", j.source_kind AS "sourceKind",
      j.source_key AS "sourceKey", j.source_scope AS "sourceScope",
      j.run_id AS "runId", j.item_index AS "itemIndex", j.operation,
      j.payload, j.attempts, j.max_attempts AS "maxAttempts", j.priority
  ),
  abandoned AS (
    UPDATE ${attemptsTable} AS a
    SET finished_at = now(), outcome = 'abandoned'
    FROM claimed
    WHERE claimed.attempts > 1
      AND a.job_id = claimed.id
      AND a.attempt_no = claimed.attempts - 1
      AND a.finished_at IS NULL
  ),
  logged AS (
    INSERT INTO ${attemptsTable} (job_id, attempt_no, worker_id)
    SELECT id, attempts, $1 FROM claimed
  )
  SELECT * FROM claimed`;
}

async function claimReady(
  client: PrismaClient | Prisma.TransactionClient,
  readySql: string,
  params: unknown[],
) {
  return (await client.$queryRawUnsafe(readySql, ...params)) as ClaimedJob[];
}

async function claimExpired(
  client: PrismaClient | Prisma.TransactionClient,
  expiredSql: string,
  params: unknown[],
  limit: number,
) {
  const expiredParams = [...params];
  expiredParams[2] = limit;
  return (await client.$queryRawUnsafe(
    expiredSql,
    ...expiredParams,
  )) as ClaimedJob[];
}

export async function claimJobs(
  prisma: PrismaClient,
  workerId: string,
  count: number,
  leaseMs: number = LEASE_MS_DEFAULT,
  filter: ClaimFilter = {},
  options: { skipExhaustCheck?: boolean } = {},
): Promise<ClaimedJob[]> {
  if (count <= 0) return [];
  const params: unknown[] = [workerId, leaseMs / 1000, count];
  const filterClause = buildFilterClause(filter, params);
  const readySql = claimBatchSql(
    "status IN ('pending', 'retrying')",
    filterClause,
  );
  const expiredSql = claimBatchSql(
    "status = 'claimed' AND lease_expires_at IS NOT NULL AND lease_expires_at <= now()",
    filterClause,
  );

  // Hot path for runner passes that already reclaimed stale leases: one SQL
  // round trip whenever any ready work exists. If no ready work remains, fall
  // back to an atomic exhaust + reclaim pass so partial ready claims can never
  // be orphaned if a follow-up query fails.
  if (options.skipExhaustCheck) {
    const ready = await claimReady(prisma, readySql, params);
    if (ready.length > 0) return ready;
    return prisma.$transaction(async (tx) => {
      await exhaustExpiredClaims(tx);
      return claimExpired(tx, expiredSql, params, count);
    });
  }

  return prisma.$transaction(async (tx) => {
    await exhaustExpiredClaims(tx);
    const ready = await claimReady(tx, readySql, params);
    if (ready.length >= count) return ready;
    const reclaimed = await claimExpired(
      tx,
      expiredSql,
      params,
      count - ready.length,
    );
    return reclaimed.length ? [...ready, ...reclaimed] : ready;
  });
}

// One atomic claim: exactly one worker wins each ready job. Stale leases
// (worker died mid-processing) are reclaimable by any worker, which is how
// restarts recover without a separate recovery pass.
export async function claimNextJob(
  prisma: PrismaClient,
  workerId: string,
  leaseMs: number = LEASE_MS_DEFAULT,
  filter: ClaimFilter = {},
): Promise<ClaimedJob | null> {
  const [job] = await claimJobs(prisma, workerId, 1, leaseMs, filter);
  return job ?? null;
}
