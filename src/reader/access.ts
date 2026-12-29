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
} from "./access-policy";
import { extractClientKey } from "./client-identity";
import {
  defaultDailyLimit,
  hashInviteToken,
  utcDayString,
  verifyReaderInviteCode,
} from "./invites";
import {
  authorizePublicAccess,
  getDefaultPublicLimiter,
  isGlobalDailyCapReached,
  resolvePrisma,
  tryConsumeGlobalDailySlot,
  type PrismaProvider,
} from "./public-access";
import {
  readPublicClientLimits,
  type PublicClientLimiter,
} from "./public-limiter";
import {
  ReaderSpendRefusedError,
  type ReaderRateLimitDecision,
  type ReaderSpendGuards,
} from "./spend-guard";

const DEFAULT_GLOBAL_DAILY_LIMIT = 150;
const DEFAULT_BURST_LIMIT_PER_MINUTE = 10;
const BURST_WINDOW_MS = 60_000;

export type ReaderAccessDecision =
  | {
      status: "allowed";
      inviteId: string | null;
      release?: () => void;
      spendGuard?: ReaderSpendGuards;
    }
  | { status: "unauthorized" }
  | ReaderRateLimitDecision
  | { status: "service_paused" };

export type PersonalDailyQuota = {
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

type InviteBurstRow = Pick<
  LockedInviteRow,
  "window_started_at" | "requests_in_window"
>;

type InviteDailyRow = Pick<
  LockedInviteRow,
  "revoked_at" | "daily_limit" | "usage_day" | "questions_today"
>;

function evaluateInviteBurst(
  invite: InviteBurstRow,
  {
    now,
    cutoff,
    burstCap,
    countBurst,
  }: {
    now: Date;
    cutoff: Date;
    burstCap: number;
    countBurst: boolean;
  },
):
  | { allowed: true; nextWindowStart: Date; nextBurstCount: number }
  | { allowed: false; decision: ReaderRateLimitDecision } {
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
      allowed: false,
      decision: {
        status: "rate_limited",
        scope: "invite_burst",
        reason: "burst",
        retryAfterSeconds,
      },
    };
  }

  return { allowed: true, nextWindowStart, nextBurstCount };
}

function createInviteSpendGuard(
  prismaOrFactory: PrismaProvider,
  verifier: string,
  {
    now,
    env,
    globalCap,
  }: {
    now: Date;
    env: Record<string, string | undefined>;
    globalCap: number;
  },
): ReaderSpendGuards {
  const usageTable = qualifiedTable("reader_usage_days");
  const invitesTable = qualifiedTable("reader_invites");
  const today = utcDayString(now);
  const fallbackDailyCap = defaultDailyLimit(env);

  let claimed: Promise<void> | null = null;
  const claim = (): Promise<void> => {
    if (!claimed) {
      claimed = (async () => {
        const prisma = resolvePrisma(prismaOrFactory);
        const refusal = await prisma.$transaction(
          async (tx): Promise<ReaderRateLimitDecision | null> => {
            const locked = await tx.$queryRawUnsafe<LockedInviteRow[]>(
              `SELECT id, revoked_at, daily_limit, window_started_at, requests_in_window, usage_day, questions_today
               FROM ${invitesTable}
               WHERE verifier = $1
               FOR UPDATE`,
              verifier,
            );
            const invite = locked[0];
            if (!invite || invite.revoked_at) {
              throw new Error("Invite session is no longer active.");
            }

            // Compare monotonically (`>=`) so clock skew across UTC midnight
            // cannot reset a newer day's counter back to zero.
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
               SET usage_day = $1,
                   questions_today = $2,
                   last_used_at = $3
               WHERE id = $4::uuid`,
              effectiveDay,
              currentDaily + 1,
              now,
              invite.id,
            );
            return null;
          },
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
    const prisma = resolvePrisma(prismaOrFactory);
    const rows = await prisma.$queryRawUnsafe<InviteDailyRow[]>(
      `SELECT revoked_at, daily_limit, usage_day, questions_today
       FROM ${invitesTable}
       WHERE verifier = $1`,
      verifier,
    );
    const invite = rows[0];
    if (!invite || invite.revoked_at) {
      throw new Error("Invite session is no longer active.");
    }
    const sameOrNewerDay = invite.usage_day >= today;
    const currentDaily = sameOrNewerDay ? invite.questions_today : 0;
    const inviteCap = invite.daily_limit ?? fallbackDailyCap;
    if (currentDaily >= inviteCap) {
      throw new ReaderSpendRefusedError({
        status: "rate_limited",
        scope: "invite_daily",
        reason: "personal_daily",
      });
    }
    if (await isGlobalDailyCapReached(prisma, usageTable, today, globalCap)) {
      throw new ReaderSpendRefusedError({
        status: "rate_limited",
        scope: "global_daily",
        reason: "capacity",
      });
    }
  };

  return { check, claim };
}

async function authorizeWithPreDb(
  prismaOrFactory: PrismaProvider,
  headers: HeaderReader,
  pre: PreDbAccessResult,
  {
    consume,
    lazySpend = false,
    spendGuardProvider,
    now,
    env,
    publicLimiter,
  }: {
    consume: ReaderQuotaConsume;
    lazySpend?: boolean;
    spendGuardProvider?: PrismaProvider;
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

  const globalCap = globalDailyLimit(env);
  if (pre.status === "check_global_quota") {
    const spendingConsume =
      consume === "question" || consume === "question_upgrade"
        ? consume
        : "burst";
    return authorizePublicAccess(prismaOrFactory, headers, {
      consume: spendingConsume,
      lazySpend,
      now,
      env,
      publicLimiter,
      globalCap,
    });
  }

  const prisma = resolvePrisma(prismaOrFactory);
  const usageTable = qualifiedTable("reader_usage_days");
  const today = utcDayString(now);
  const countBurst = consume !== "question_upgrade";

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

    const burst = evaluateInviteBurst(invite, {
      now,
      cutoff,
      burstCap,
      countBurst,
    });
    if (!burst.allowed) return burst.decision;

    if (lazySpend) {
      await tx.$executeRawUnsafe(
        `UPDATE ${invitesTable}
         SET window_started_at = $1,
             requests_in_window = $2,
             last_used_at = $3
         WHERE id = $4::uuid`,
        burst.nextWindowStart,
        burst.nextBurstCount,
        now,
        invite.id,
      );
      return {
        status: "allowed",
        inviteId: invite.id,
        spendGuard: createInviteSpendGuard(
          spendGuardProvider ?? prismaOrFactory,
          verifier,
          { now, env, globalCap },
        ),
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
        burst.nextWindowStart,
        burst.nextBurstCount,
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
      burst.nextWindowStart,
      burst.nextBurstCount,
      effectiveDay,
      currentDaily + 1,
      now,
      invite.id,
    );
    return { status: "allowed", inviteId: invite.id };
  });
}

export async function authorizeReaderSession(
  prismaOrFactory: PrismaProvider,
  headers: HeaderReader,
  {
    consume = "none",
    lazySpend = false,
    mode = readAccessMode(),
    now = new Date(),
    env = process.env,
    publicLimiter = getDefaultPublicLimiter(),
  }: {
    consume?: ReaderQuotaConsume;
    lazySpend?: boolean;
    mode?: ReaderAccessMode;
    now?: Date;
    env?: Record<string, string | undefined>;
    publicLimiter?: PublicClientLimiter;
  } = {},
): Promise<ReaderAccessDecision> {
  const pre = evaluatePreDbAccess(headers, mode, consume);
  return authorizeWithPreDb(prismaOrFactory, headers, pre, {
    consume,
    lazySpend,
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
    lazySpend?: boolean;
    detectActiveSession?: boolean;
    retainClient?: boolean;
    prisma?: PrismaClient;
    prismaProvider?: PrismaProvider;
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

  let ownedClient: ReturnType<typeof database> | undefined;
  const getPrisma = () => options.prisma ?? (ownedClient ??= database());
  const lazyProvider = options.prismaProvider ?? getPrisma;
  let handedOff = false;
  try {
    const decision = await authorizeWithPreDb(
      options.lazySpend && pre.status === "check_global_quota"
        ? lazyProvider
        : getPrisma,
      headers,
      pre,
      {
        consume,
        lazySpend: options.lazySpend,
        spendGuardProvider: options.prismaProvider ?? getPrisma,
        now: new Date(),
        env: process.env,
        publicLimiter: getDefaultPublicLimiter(),
      },
    );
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
