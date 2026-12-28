import { createHash, randomBytes } from "node:crypto";
import { database, qualifiedTable } from "../db";
import type { PrismaClient } from "../generated/prisma/client";
import {
  evaluatePreDbAccess,
  isValidInviteTokenFormat,
  parseCookieValue,
  positiveEnvInt,
  READER_INVITE_COOKIE,
  readAccessMode,
  requiresReaderInvite,
  type HeaderReader,
  type PreDbAccessResult,
  type ReaderAccessMode,
  type ReaderQuotaConsume,
  type ReaderRateLimitReason,
} from "./access-policy";
import { extractClientKey } from "./client-identity";
import {
  createPublicClientLimiter,
  readPublicClientLimits,
  type PublicClientLimiter,
  type PublicLimitAdmission,
} from "./public-limiter";

const DEFAULT_DAILY_LIMIT = 30;
const DEFAULT_GLOBAL_DAILY_LIMIT = 150;
const DEFAULT_BURST_LIMIT_PER_MINUTE = 10;
const MAX_LIMIT = 10_000;
const BURST_WINDOW_MS = 60_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Store the default limiter on globalThis so separate Next.js route-handler and
// RSC bundles share one process-wide burst, personal-daily, and concurrency state
// (mirroring sharedDatabase in src/db.ts).
const globalForPublicLimiter = globalThis as typeof globalThis & {
  __klarantwortPublicLimiter?: PublicClientLimiter;
};

function getDefaultPublicLimiter(): PublicClientLimiter {
  if (!globalForPublicLimiter.__klarantwortPublicLimiter) {
    globalForPublicLimiter.__klarantwortPublicLimiter =
      createPublicClientLimiter();
  }
  return globalForPublicLimiter.__klarantwortPublicLimiter;
}

type ReaderRateLimitScope =
  | "invite_burst"
  | "invite_daily"
  | "global_daily"
  | "public_burst"
  | "public_daily"
  | "public_concurrency";

export type ReaderAccessDecision =
  | { status: "allowed"; inviteId: string | null; release?: () => void }
  | { status: "unauthorized" }
  | {
      status: "rate_limited";
      scope: ReaderRateLimitScope;
      reason: ReaderRateLimitReason;
      retryAfterSeconds?: number;
    }
  | { status: "service_paused" };

type PersonalDailyQuota = {
  remaining: number;
  limit: number;
};

type LockedInviteRow = {
  id: string;
  revoked_at: Date | null;
  daily_limit: number | null;
  window_started_at: Date;
  requests_in_window: number;
  usage_day: string;
  questions_today: number;
};

function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function utcDayString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function defaultDailyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveEnvInt(env.READER_DEFAULT_DAILY_LIMIT, DEFAULT_DAILY_LIMIT);
}

function globalDailyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveEnvInt(
    env.READER_GLOBAL_DAILY_LIMIT,
    DEFAULT_GLOBAL_DAILY_LIMIT,
  );
}

function burstLimitPerMinute(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveEnvInt(
    env.READER_BURST_LIMIT_PER_MINUTE,
    DEFAULT_BURST_LIMIT_PER_MINUTE,
  );
}

type RawQueryRunner = Pick<PrismaClient, "$queryRawUnsafe">;

async function isGlobalDailyCapReached(
  db: RawQueryRunner,
  usageTable: string,
  today: string,
  globalCap: number,
): Promise<boolean> {
  const usageRows = await db.$queryRawUnsafe<{ questions_count: number }[]>(
    `SELECT questions_count FROM ${usageTable} WHERE day = $1`,
    today,
  );
  return (usageRows[0]?.questions_count ?? 0) >= globalCap;
}

async function tryConsumeGlobalDailySlot(
  db: RawQueryRunner,
  usageTable: string,
  today: string,
  now: Date,
  globalCap: number,
): Promise<boolean> {
  const admitted = await db.$queryRawUnsafe<{ questions_count: number }[]>(
    `INSERT INTO ${usageTable} (day, questions_count, updated_at)
     VALUES ($1, 1, $2)
     ON CONFLICT (day) DO UPDATE
       SET questions_count = ${usageTable}.questions_count + 1,
           updated_at = EXCLUDED.updated_at
       WHERE ${usageTable}.questions_count < $3
     RETURNING questions_count`,
    today,
    now,
    globalCap,
  );
  return admitted.length > 0;
}

export async function issueReaderInvite(
  prisma: PrismaClient,
  label: string,
  options: { dailyLimit?: number } = {},
) {
  const trimmed = label.trim();
  if (!trimmed || trimmed.length > 100) {
    throw new Error("Label must contain 1–100 characters");
  }
  const { dailyLimit } = options;
  if (
    dailyLimit !== undefined &&
    (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > MAX_LIMIT)
  ) {
    throw new Error(
      `Daily limit must be an integer between 1 and ${MAX_LIMIT}`,
    );
  }

  const token = randomBytes(32).toString("base64url");
  const record = await prisma.readerInvite.create({
    data: {
      label: trimmed,
      verifier: hashInviteToken(token),
      dailyLimit: dailyLimit ?? null,
    },
  });

  return {
    id: record.id,
    label: record.label,
    token,
    dailyLimit: record.dailyLimit,
    effectiveDailyLimit: record.dailyLimit ?? defaultDailyLimit(),
  };
}

export async function listReaderInvites(
  prisma: PrismaClient,
  now = new Date(),
) {
  const today = utcDayString(now);
  const fallbackLimit = defaultDailyLimit();
  const rows = await prisma.readerInvite.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      label: true,
      dailyLimit: true,
      createdAt: true,
      revokedAt: true,
      lastUsedAt: true,
      usageDay: true,
      questionsToday: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    status: row.revokedAt ? ("revoked" as const) : ("active" as const),
    dailyLimit: row.dailyLimit,
    effectiveDailyLimit: row.dailyLimit ?? fallbackLimit,
    questionsToday: row.usageDay === today ? row.questionsToday : 0,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
  }));
}

export async function revokeReaderInvite(
  prisma: PrismaClient,
  id: string,
): Promise<boolean> {
  if (!UUID_PATTERN.test(id)) return false;
  const result = await prisma.readerInvite.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count === 1;
}

export async function verifyReaderInviteCode(
  prisma: PrismaClient,
  rawCode: string | null | undefined,
): Promise<
  | { valid: true; id: string; token: string; dailyLimit: number | null }
  | { valid: false }
> {
  const trimmed = rawCode?.trim() ?? "";
  if (!isValidInviteTokenFormat(trimmed)) return { valid: false };
  const record = await prisma.readerInvite.findUnique({
    where: { verifier: hashInviteToken(trimmed) },
    select: { id: true, revokedAt: true, dailyLimit: true },
  });
  if (!record || record.revokedAt) return { valid: false };
  return {
    valid: true,
    id: record.id,
    token: trimmed,
    dailyLimit: record.dailyLimit,
  };
}

type AllowedPublicAdmission = Extract<PublicLimitAdmission, { allowed: true }>;

function toPublicRefusal(
  admission: Exclude<PublicLimitAdmission, { allowed: true }>,
): ReaderAccessDecision {
  return {
    status: "rate_limited",
    scope: admission.scope,
    reason: admission.reason,
    ...(admission.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: admission.retryAfterSeconds }
      : {}),
  };
}

function admitPublicPreDb(
  headers: HeaderReader,
  {
    consume,
    countBurst,
    acquireConcurrency,
    now,
    env,
    publicLimiter,
  }: {
    consume: "burst" | "question";
    countBurst: boolean;
    acquireConcurrency: boolean;
    now: Date;
    env: Record<string, string | undefined>;
    publicLimiter: PublicClientLimiter;
  },
): PublicLimitAdmission {
  return publicLimiter.tryAdmit(extractClientKey(headers, env), {
    nowMs: now.getTime(),
    today: utcDayString(now),
    consume,
    countBurst,
    acquireConcurrency,
    limits: readPublicClientLimits(env),
  });
}

function rollbackPublicAdmission(admission: AllowedPublicAdmission): void {
  admission.refundDaily();
  admission.release();
}

async function authorizePublicGlobalQuota(
  prisma: PrismaClient,
  admission: AllowedPublicAdmission,
  {
    consume,
    now,
    env,
  }: {
    consume: "burst" | "question";
    now: Date;
    env: Record<string, string | undefined>;
  },
): Promise<ReaderAccessDecision> {
  const usageTable = qualifiedTable("reader_usage_days");
  const today = utcDayString(now);
  const globalCap = globalDailyLimit(env);

  try {
    if (consume === "burst") {
      const capped = await isGlobalDailyCapReached(
        prisma,
        usageTable,
        today,
        globalCap,
      );
      if (capped) {
        rollbackPublicAdmission(admission);
        return {
          status: "rate_limited",
          scope: "global_daily",
          reason: "capacity",
        };
      }
      return { status: "allowed", inviteId: null, release: admission.release };
    }
    const admitted = await tryConsumeGlobalDailySlot(
      prisma,
      usageTable,
      today,
      now,
      globalCap,
    );
    if (!admitted) {
      rollbackPublicAdmission(admission);
      return {
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      };
    }
    return { status: "allowed", inviteId: null, release: admission.release };
  } catch (cause) {
    rollbackPublicAdmission(admission);
    throw cause;
  }
}

async function authorizeWithPreDb(
  prisma: PrismaClient,
  headers: HeaderReader,
  pre: PreDbAccessResult,
  {
    consume,
    countBurst,
    acquireConcurrency,
    now,
    env,
    publicLimiter,
  }: {
    consume: ReaderQuotaConsume;
    countBurst: boolean;
    acquireConcurrency: boolean;
    now: Date;
    env: Record<string, string | undefined>;
    publicLimiter: PublicClientLimiter;
  },
): Promise<ReaderAccessDecision> {
  if (
    pre.status === "service_paused" ||
    pre.status === "unauthorized" ||
    pre.status === "allowed"
  ) {
    return pre;
  }

  const usageTable = qualifiedTable("reader_usage_days");
  const today = utcDayString(now);
  const globalCap = globalDailyLimit(env);

  if (pre.status === "check_global_quota") {
    const spendingConsume = consume === "question" ? "question" : "burst";
    const admission = admitPublicPreDb(headers, {
      consume: spendingConsume,
      countBurst,
      acquireConcurrency,
      now,
      env,
      publicLimiter,
    });
    if (!admission.allowed) return toPublicRefusal(admission);
    return authorizePublicGlobalQuota(prisma, admission, {
      consume: spendingConsume,
      now,
      env,
    });
  }

  const invitesTable = qualifiedTable("reader_invites");
  const verifier = hashInviteToken(pre.token);

  if (consume === "none") {
    const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
      `UPDATE ${invitesTable}
       SET last_used_at = $1
       WHERE verifier = $2 AND revoked_at IS NULL
       RETURNING id`,
      now,
      verifier,
    );
    const matched = rows[0];
    return matched
      ? { status: "allowed", inviteId: matched.id }
      : { status: "unauthorized" };
  }

  const cutoff = new Date(now.getTime() - BURST_WINDOW_MS);
  const burstCap = burstLimitPerMinute(env);
  const fallbackDailyCap = defaultDailyLimit(env);

  // Lock reader_invites first, then reader_usage_days so concurrent requests
  // always acquire row locks in one order and refuse before writing when capped.
  return prisma.$transaction(async (tx): Promise<ReaderAccessDecision> => {
    const locked = await tx.$queryRawUnsafe<LockedInviteRow[]>(
      `SELECT id, revoked_at, daily_limit, window_started_at, requests_in_window, usage_day, questions_today
       FROM ${invitesTable}
       WHERE verifier = $1
       FOR UPDATE`,
      verifier,
    );
    const invite = locked[0];
    if (!invite || invite.revoked_at) return { status: "unauthorized" };

    const inBurstWindow =
      invite.requests_in_window > 0 && invite.window_started_at > cutoff;
    const nextWindowStart = inBurstWindow ? invite.window_started_at : now;
    const nextBurstCount = countBurst
      ? inBurstWindow
        ? invite.requests_in_window + 1
        : 1
      : invite.requests_in_window;

    if (countBurst && nextBurstCount > burstCap) {
      const retryAfterSeconds = Math.max(
        1,
        Math.min(
          60,
          Math.ceil(
            (invite.window_started_at.getTime() +
              BURST_WINDOW_MS -
              now.getTime()) /
              1000,
          ),
        ),
      );
      return {
        status: "rate_limited",
        scope: "invite_burst",
        reason: "burst",
        retryAfterSeconds,
      };
    }

    // Compare monotonically (`>=`) so clock skew across UTC midnight cannot
    // reset a newer day's counter back to zero.
    const sameOrNewerDay = invite.usage_day >= today;
    const effectiveDay = sameOrNewerDay ? invite.usage_day : today;
    const currentDaily = sameOrNewerDay ? invite.questions_today : 0;
    const inviteCap = invite.daily_limit ?? fallbackDailyCap;

    if (currentDaily >= inviteCap) {
      return {
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      };
    }

    if (consume === "burst") {
      // Refuses embedding calls on /api/select and follow-up selection once
      // daily caps are exhausted without consuming a question slot yet.
      if (await isGlobalDailyCapReached(tx, usageTable, today, globalCap)) {
        return {
          status: "rate_limited",
          scope: "global_daily",
          reason: "capacity",
        };
      }

      await tx.$executeRawUnsafe(
        `UPDATE ${invitesTable}
         SET window_started_at = $1,
             requests_in_window = $2,
             usage_day = $3,
             questions_today = $4,
             last_used_at = $5
         WHERE id = $6::uuid`,
        nextWindowStart,
        nextBurstCount,
        effectiveDay,
        currentDaily,
        now,
        invite.id,
      );
      return { status: "allowed", inviteId: invite.id };
    }

    const admittedGlobal = await tryConsumeGlobalDailySlot(
      tx,
      usageTable,
      today,
      now,
      globalCap,
    );
    if (!admittedGlobal) {
      return {
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      };
    }

    await tx.$executeRawUnsafe(
      `UPDATE ${invitesTable}
       SET window_started_at = $1,
           requests_in_window = $2,
           usage_day = $3,
           questions_today = $4,
           last_used_at = $5
       WHERE id = $6::uuid`,
      nextWindowStart,
      nextBurstCount,
      effectiveDay,
      currentDaily + 1,
      now,
      invite.id,
    );
    return { status: "allowed", inviteId: invite.id };
  });
}

export async function authorizeReaderSession(
  prisma: PrismaClient,
  headers: HeaderReader,
  {
    consume = "none",
    countBurst = true,
    acquireConcurrency = true,
    mode = readAccessMode(),
    now = new Date(),
    env = process.env,
    publicLimiter = getDefaultPublicLimiter(),
  }: {
    consume?: ReaderQuotaConsume;
    countBurst?: boolean;
    acquireConcurrency?: boolean;
    mode?: ReaderAccessMode;
    now?: Date;
    env?: Record<string, string | undefined>;
    publicLimiter?: PublicClientLimiter;
  } = {},
): Promise<ReaderAccessDecision> {
  const pre = evaluatePreDbAccess(headers, mode, consume);
  return authorizeWithPreDb(prisma, headers, pre, {
    consume,
    countBurst,
    acquireConcurrency,
    now,
    env,
    publicLimiter,
  });
}

async function lookupActiveInviteId(
  headers: HeaderReader,
  prisma?: PrismaClient,
): Promise<string | null> {
  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  if (!isValidInviteTokenFormat(token)) return null;
  const client = prisma ?? database();
  try {
    const verified = await verifyReaderInviteCode(client, token);
    return verified.valid ? verified.id : null;
  } catch {
    return null;
  } finally {
    if (!prisma) await client.$disconnect();
  }
}

type ReaderPageAccessResult = ReaderAccessDecision & {
  prisma?: ReturnType<typeof database>;
};

// Server-page helper that short-circuits on localhost, public non-spending
// reads, public pre-DB throttles, or invalid cookies without opening a pool
// and validates active invite sessions and optional quota in DB. When
// retainClient is true and access is allowed, the caller takes ownership of
// disconnecting `result.prisma`.
export async function checkReaderPageAccess(
  headers: HeaderReader,
  options: {
    consume?: ReaderQuotaConsume;
    detectActiveSession?: boolean;
    retainClient?: boolean;
    prisma?: PrismaClient;
  } = {},
): Promise<ReaderPageAccessResult> {
  const mode = readAccessMode();
  const consume = options.consume ?? "none";
  const pre = evaluatePreDbAccess(headers, mode, consume);

  if (pre.status === "service_paused" || pre.status === "unauthorized") {
    return pre;
  }
  if (pre.status === "allowed") {
    if (options.detectActiveSession && mode === "public") {
      return {
        status: "allowed",
        inviteId: await lookupActiveInviteId(headers, options.prisma),
      };
    }
    return pre;
  }

  const now = new Date();
  const env = process.env;
  let preAdmittedPublic: AllowedPublicAdmission | undefined;
  let spendingConsume: "burst" | "question" = "burst";
  if (pre.status === "check_global_quota") {
    spendingConsume = consume === "question" ? "question" : "burst";
    const admission = admitPublicPreDb(headers, {
      consume: spendingConsume,
      countBurst: true,
      acquireConcurrency: true,
      now,
      env,
      publicLimiter: getDefaultPublicLimiter(),
    });
    if (!admission.allowed) return toPublicRefusal(admission);
    preAdmittedPublic = admission;
  }

  let ownedClient: ReturnType<typeof database> | undefined;
  let client: PrismaClient;
  try {
    client = options.prisma ?? (ownedClient = database());
  } catch (cause) {
    if (preAdmittedPublic) rollbackPublicAdmission(preAdmittedPublic);
    throw cause;
  }
  let handedOff = false;
  try {
    const decision = preAdmittedPublic
      ? await authorizePublicGlobalQuota(client, preAdmittedPublic, {
          consume: spendingConsume,
          now,
          env,
        })
      : await authorizeWithPreDb(client, headers, pre, {
          consume,
          countBurst: true,
          acquireConcurrency: true,
          now,
          env,
          publicLimiter: getDefaultPublicLimiter(),
        });
    if (decision.status === "allowed" && options.retainClient && ownedClient) {
      handedOff = true;
      return { ...decision, prisma: ownedClient };
    }
    return decision;
  } finally {
    if (ownedClient && !handedOff) await ownedClient.$disconnect();
  }
}

// Personal-only daily question allowance lookup. Backed strictly by the
// normalized client IP / IPv6 /64 daily bucket in public mode and the active
// invite's daily bucket in invite mode; never reads or discloses the internal
// global ReaderUsageDay limit or count.
export async function getPersonalDailyQuota(
  headers: HeaderReader,
  options: {
    mode?: ReaderAccessMode;
    now?: Date;
    env?: Record<string, string | undefined>;
    prisma?: PrismaClient;
    publicLimiter?: PublicClientLimiter;
  } = {},
): Promise<PersonalDailyQuota | null> {
  const env = options.env ?? process.env;
  const mode = options.mode ?? readAccessMode(env);
  if (mode === "disabled") return null;

  const now = options.now ?? new Date();
  const today = utcDayString(now);

  if (mode === "public") {
    const publicLimiter = options.publicLimiter ?? getDefaultPublicLimiter();
    const { dailyLimit } = readPublicClientLimits(env);
    const used = publicLimiter.getDailyUsed(
      extractClientKey(headers, env),
      today,
    );
    return {
      remaining: Math.max(0, dailyLimit - used),
      limit: dailyLimit,
    };
  }

  if (!requiresReaderInvite(headers, mode)) return null;

  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  if (!isValidInviteTokenFormat(token)) return null;

  const ownsClient = !options.prisma;
  let client: PrismaClient | undefined;
  try {
    client = options.prisma ?? database();
    const record = await client.readerInvite.findUnique({
      where: { verifier: hashInviteToken(token) },
      select: {
        revokedAt: true,
        dailyLimit: true,
        usageDay: true,
        questionsToday: true,
      },
    });
    if (!record || record.revokedAt) return null;
    const limit = record.dailyLimit ?? defaultDailyLimit(env);
    const used = record.usageDay >= today ? record.questionsToday : 0;
    return {
      remaining: Math.max(0, limit - used),
      limit,
    };
  } catch {
    return null;
  } finally {
    if (ownsClient && client) await client.$disconnect();
  }
}

// Checks whether the request already holds an active invite cookie without
// opening a database connection when no cookie is present (e.g. health checks).
export async function hasActiveReaderSession(
  headers: HeaderReader,
): Promise<boolean> {
  return (await lookupActiveInviteId(headers)) !== null;
}
