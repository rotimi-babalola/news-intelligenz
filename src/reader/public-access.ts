import { qualifiedTable } from "../db";
import type { PrismaClient } from "../generated/prisma/client";
import type { HeaderReader } from "./access-policy";
import { extractClientKey } from "./client-identity";
import { utcDayString } from "./invites";
import {
  createPublicClientLimiter,
  readPublicClientLimits,
  type PublicClientLimiter,
  type PublicLimitAdmission,
} from "./public-limiter";
import {
  ReaderSpendRefusedError,
  type ReaderRateLimitDecision,
  type ReaderSpendGuards,
} from "./spend-guard";

export type PrismaProvider = PrismaClient | (() => PrismaClient);
export type PublicSpendConsume = "burst" | "question" | "question_upgrade";

export function resolvePrisma(provider: PrismaProvider): PrismaClient {
  return typeof provider === "function" ? provider() : provider;
}

// Store the default limiter on globalThis so separate Next.js route-handler and
// RSC bundles share one process-wide burst, personal-daily, and concurrency state
// (mirroring sharedDatabase in src/db.ts).
const globalForPublicLimiter = globalThis as typeof globalThis & {
  __klarantwortPublicLimiter?: PublicClientLimiter;
};

export function getDefaultPublicLimiter(): PublicClientLimiter {
  if (!globalForPublicLimiter.__klarantwortPublicLimiter) {
    globalForPublicLimiter.__klarantwortPublicLimiter =
      createPublicClientLimiter();
  }
  return globalForPublicLimiter.__klarantwortPublicLimiter;
}

type RawQueryRunner = Pick<PrismaClient, "$queryRawUnsafe">;

export async function isGlobalDailyCapReached(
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

export async function tryConsumeGlobalDailySlot(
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

function toPublicRefusal(
  admission: Exclude<PublicLimitAdmission, { allowed: true }>,
): ReaderRateLimitDecision {
  return {
    status: "rate_limited",
    scope: admission.scope,
    reason: admission.reason,
    ...(admission.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: admission.retryAfterSeconds }
      : {}),
  };
}

async function resolvePublicDailyQuota(
  prismaOrFactory: PrismaProvider,
  clientKey: string,
  {
    consume,
    now,
    env,
    publicLimiter,
    globalCap,
    existingClaim,
  }: {
    consume: PublicSpendConsume;
    now: Date;
    env: Record<string, string | undefined>;
    publicLimiter: PublicClientLimiter;
    globalCap: number;
    existingClaim?: { refundDaily: () => void };
  },
): Promise<ReaderRateLimitDecision | null> {
  const usageTable = qualifiedTable("reader_usage_days");
  const today = utcDayString(now);
  const limits = readPublicClientLimits(env);

  if (consume === "burst") {
    if (
      !existingClaim &&
      publicLimiter.getDailyUsed(clientKey, today) >= limits.dailyLimit
    ) {
      return {
        status: "rate_limited",
        scope: "public_daily",
        reason: "personal_daily",
      };
    }
    const capped = await isGlobalDailyCapReached(
      resolvePrisma(prismaOrFactory),
      usageTable,
      today,
      globalCap,
    );
    if (capped) {
      return {
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      };
    }
    return null;
  }

  let refundDaily = existingClaim?.refundDaily;
  if (!refundDaily) {
    const claim = publicLimiter.tryClaimDaily(clientKey, { today, limits });
    if (!claim.allowed) {
      return {
        status: "rate_limited",
        scope: claim.scope,
        reason: claim.reason,
      };
    }
    refundDaily = claim.refundDaily;
  }

  try {
    const admitted = await tryConsumeGlobalDailySlot(
      resolvePrisma(prismaOrFactory),
      usageTable,
      today,
      now,
      globalCap,
    );
    if (!admitted) {
      refundDaily();
      return {
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      };
    }
    return null;
  } catch (cause) {
    refundDaily();
    throw cause;
  }
}

function createPublicSpendGuard(
  prismaOrFactory: PrismaProvider,
  clientKey: string,
  {
    now,
    env,
    publicLimiter,
    globalCap,
  }: {
    now: Date;
    env: Record<string, string | undefined>;
    publicLimiter: PublicClientLimiter;
    globalCap: number;
  },
): ReaderSpendGuards {
  let claimed: Promise<void> | null = null;
  const claim = (): Promise<void> => {
    if (!claimed) {
      claimed = (async () => {
        const refusal = await resolvePublicDailyQuota(
          prismaOrFactory,
          clientKey,
          { consume: "question", now, env, publicLimiter, globalCap },
        );
        if (refusal) throw new ReaderSpendRefusedError(refusal);
      })();
    }
    return claimed;
  };
  const check = async (): Promise<void> => {
    if (claimed) {
      await claimed;
      return;
    }
    const refusal = await resolvePublicDailyQuota(prismaOrFactory, clientKey, {
      consume: "burst",
      now,
      env,
      publicLimiter,
      globalCap,
    });
    if (refusal) throw new ReaderSpendRefusedError(refusal);
  };
  return { check, claim };
}

export async function authorizePublicAccess(
  prismaOrFactory: PrismaProvider,
  headers: HeaderReader,
  {
    consume,
    lazySpend,
    now,
    env,
    publicLimiter,
    globalCap,
  }: {
    consume: PublicSpendConsume;
    lazySpend: boolean;
    now: Date;
    env: Record<string, string | undefined>;
    publicLimiter: PublicClientLimiter;
    globalCap: number;
  },
): Promise<
  | {
      status: "allowed";
      inviteId: null;
      release: () => void;
      spendGuard?: ReaderSpendGuards;
    }
  | ReaderRateLimitDecision
> {
  const clientKey = extractClientKey(headers, env);
  const limits = readPublicClientLimits(env);
  const today = utcDayString(now);

  if (lazySpend) {
    const admission = publicLimiter.tryAdmit(clientKey, {
      nowMs: now.getTime(),
      today,
      consume: "upfront",
      limits,
    });
    if (!admission.allowed) return toPublicRefusal(admission);
    return {
      status: "allowed",
      inviteId: null,
      release: admission.release,
      spendGuard: createPublicSpendGuard(prismaOrFactory, clientKey, {
        now,
        env,
        publicLimiter,
        globalCap,
      }),
    };
  }

  const admission = publicLimiter.tryAdmit(clientKey, {
    nowMs: now.getTime(),
    today,
    consume,
    limits,
  });
  if (!admission.allowed) return toPublicRefusal(admission);
  try {
    const refusal = await resolvePublicDailyQuota(prismaOrFactory, clientKey, {
      consume,
      now,
      env,
      publicLimiter,
      globalCap,
      existingClaim: admission,
    });
    if (refusal) {
      admission.refundDaily();
      admission.release();
      return refusal;
    }
    return { status: "allowed", inviteId: null, release: admission.release };
  } catch (cause) {
    admission.refundDaily();
    admission.release();
    throw cause;
  }
}
