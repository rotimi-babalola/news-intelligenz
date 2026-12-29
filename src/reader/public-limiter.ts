import { positiveEnvInt } from "./access-policy";
import { evictExpiredOrOldest, isWindowExpired } from "./bounded-window";

const DEFAULT_PUBLIC_BURST_LIMIT_PER_MINUTE = 10;
const DEFAULT_PUBLIC_DAILY_LIMIT = 20;
const DEFAULT_PUBLIC_MAX_CONCURRENT_PER_CLIENT = 2;
const DEFAULT_BURST_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 5_000;
const DEFAULT_MAX_LEASE_MS = 5 * 60_000;
const DEFAULT_CONCURRENCY_RETRY_AFTER_SECONDS = 5;

type BurstEntry = { windowStartMs: number; count: number };
type DailyEntry = { day: string; count: number };
type InFlightLease = { id: number; acquiredAtMs: number };

type PublicClientLimits = {
  burstLimitPerMinute: number;
  dailyLimit: number;
  maxConcurrent: number;
};

export type PublicLimitAdmission =
  | { allowed: true; release: () => void; refundDaily: () => void }
  | {
      allowed: false;
      scope: "public_burst" | "public_daily" | "public_concurrency";
      reason: "burst" | "personal_daily" | "concurrency";
      retryAfterSeconds?: number;
    };

type PublicDailyClaim =
  | { allowed: true; refundDaily: () => void }
  | {
      allowed: false;
      scope: "public_daily";
      reason: "personal_daily";
    };

export type PublicClientLimiter = {
  tryAdmit(
    clientKey: string,
    options: {
      nowMs?: number;
      today: string;
      consume: "upfront" | "burst" | "question" | "question_upgrade";
      limits: PublicClientLimits;
    },
  ): PublicLimitAdmission;
  tryClaimDaily(
    clientKey: string,
    options: { today: string; limits: PublicClientLimits },
  ): PublicDailyClaim;
  getDailyUsed(clientKey: string, today: string): number;
};

export function readPublicClientLimits(
  env: Record<string, string | undefined> = process.env,
): PublicClientLimits {
  return {
    burstLimitPerMinute: positiveEnvInt(
      env.READER_PUBLIC_BURST_LIMIT_PER_MINUTE,
      DEFAULT_PUBLIC_BURST_LIMIT_PER_MINUTE,
    ),
    dailyLimit: positiveEnvInt(
      env.READER_PUBLIC_DAILY_LIMIT,
      DEFAULT_PUBLIC_DAILY_LIMIT,
    ),
    maxConcurrent: positiveEnvInt(
      env.READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT,
      DEFAULT_PUBLIC_MAX_CONCURRENT_PER_CLIENT,
    ),
  };
}

export function createPublicClientLimiter(
  config: {
    windowMs?: number;
    maxKeys?: number;
    maxLeaseMs?: number;
    concurrencyRetryAfterSeconds?: number;
  } = {},
): PublicClientLimiter {
  const windowMs = config.windowMs ?? DEFAULT_BURST_WINDOW_MS;
  const maxKeys = config.maxKeys ?? DEFAULT_MAX_KEYS;
  const maxLeaseMs = config.maxLeaseMs ?? DEFAULT_MAX_LEASE_MS;
  const concurrencyRetryAfterSeconds =
    config.concurrencyRetryAfterSeconds ??
    DEFAULT_CONCURRENCY_RETRY_AFTER_SECONDS;

  const burstWindows = new Map<string, BurstEntry>();
  const dailyCounters = new Map<string, DailyEntry>();
  const inFlightLeases = new Map<string, InFlightLease[]>();
  let nextLeaseId = 1;

  function pruneClientLeases(
    clientKey: string,
    nowMs: number,
  ): InFlightLease[] {
    const existing = inFlightLeases.get(clientKey);
    if (!existing) return [];
    const active = existing.filter(
      (lease) => !isWindowExpired(lease.acquiredAtMs, nowMs, maxLeaseMs),
    );
    if (active.length === 0) {
      inFlightLeases.delete(clientKey);
      return [];
    }
    if (active.length !== existing.length) {
      inFlightLeases.set(clientKey, active);
    }
    return active;
  }

  function sweepStaleLeases(nowMs: number): void {
    for (const [key, leases] of inFlightLeases) {
      const active = leases.filter(
        (lease) => !isWindowExpired(lease.acquiredAtMs, nowMs, maxLeaseMs),
      );
      if (active.length === 0) {
        inFlightLeases.delete(key);
      } else if (active.length !== leases.length) {
        inFlightLeases.set(key, active);
      }
    }
  }

  function getDailyUsed(clientKey: string, today: string): number {
    const entry = dailyCounters.get(clientKey);
    if (!entry || entry.day < today) return 0;
    return entry.count;
  }

  function claimDailyInternal(
    clientKey: string,
    today: string,
    limits: PublicClientLimits,
  ): PublicDailyClaim {
    const currentDaily = getDailyUsed(clientKey, today);
    if (currentDaily >= limits.dailyLimit) {
      return {
        allowed: false,
        scope: "public_daily",
        reason: "personal_daily",
      };
    }
    const existingDaily = dailyCounters.get(clientKey);
    let effectiveDay: string;
    if (existingDaily && existingDaily.day >= today) {
      existingDaily.count += 1;
      effectiveDay = existingDaily.day;
    } else {
      if (existingDaily) dailyCounters.delete(clientKey);
      evictExpiredOrOldest(
        dailyCounters,
        maxKeys,
        (entry) => entry.day < today,
      );
      dailyCounters.set(clientKey, { day: today, count: 1 });
      effectiveDay = today;
    }

    let refunded = false;
    const refundDaily = () => {
      if (refunded) return;
      refunded = true;
      const entry = dailyCounters.get(clientKey);
      if (!entry || entry.day !== effectiveDay || entry.count <= 0) return;
      if (entry.count <= 1) {
        dailyCounters.delete(clientKey);
      } else {
        entry.count -= 1;
      }
    };
    return { allowed: true, refundDaily };
  }

  return {
    tryAdmit(
      clientKey: string,
      { nowMs = Date.now(), today, consume, limits },
    ): PublicLimitAdmission {
      const checkDaily = consume !== "upfront";
      const countBurst = consume !== "question_upgrade";
      const acquireConcurrency = consume !== "question_upgrade";
      const consumesDaily =
        consume === "question" || consume === "question_upgrade";

      // 1. Concurrency check (never evict active in-flight leases).
      let activeLeases: InFlightLease[] = [];
      if (acquireConcurrency) {
        activeLeases = pruneClientLeases(clientKey, nowMs);
        if (activeLeases.length >= limits.maxConcurrent) {
          return {
            allowed: false,
            scope: "public_concurrency",
            reason: "concurrency",
            retryAfterSeconds: concurrencyRetryAfterSeconds,
          };
        }
        if (activeLeases.length === 0 && inFlightLeases.size >= maxKeys) {
          sweepStaleLeases(nowMs);
          if (inFlightLeases.size >= maxKeys) {
            return {
              allowed: false,
              scope: "public_concurrency",
              reason: "concurrency",
              retryAfterSeconds: concurrencyRetryAfterSeconds,
            };
          }
        }
      }

      // 2. Personal UTC-day daily limit check (monotonic day rollover).
      if (checkDaily) {
        const currentDaily = getDailyUsed(clientKey, today);
        if (currentDaily >= limits.dailyLimit) {
          return {
            allowed: false,
            scope: "public_daily",
            reason: "personal_daily",
          };
        }
      }

      // 3. Per-client rolling burst check.
      let existingBurst: BurstEntry | undefined;
      let burstActive = false;
      if (countBurst) {
        existingBurst = burstWindows.get(clientKey);
        burstActive =
          existingBurst !== undefined &&
          !isWindowExpired(existingBurst.windowStartMs, nowMs, windowMs);
        if (existingBurst && !burstActive) {
          burstWindows.delete(clientKey);
          existingBurst = undefined;
        }
        if (
          burstActive &&
          existingBurst &&
          existingBurst.count >= limits.burstLimitPerMinute
        ) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((existingBurst.windowStartMs + windowMs - nowMs) / 1000),
          );
          return {
            allowed: false,
            scope: "public_burst",
            reason: "burst",
            retryAfterSeconds,
          };
        }
      }

      // All checks passed — commit mutations synchronously.
      if (countBurst) {
        if (burstActive && existingBurst) {
          existingBurst.count += 1;
        } else {
          evictExpiredOrOldest(burstWindows, maxKeys, (entry) =>
            isWindowExpired(entry.windowStartMs, nowMs, windowMs),
          );
          burstWindows.set(clientKey, { windowStartMs: nowMs, count: 1 });
        }
      }

      let refundDaily = () => {};
      if (consumesDaily) {
        const claim = claimDailyInternal(clientKey, today, limits);
        if (!claim.allowed) return claim;
        refundDaily = claim.refundDaily;
      }

      let release = () => {};
      if (acquireConcurrency) {
        const leaseId = nextLeaseId++;
        const updatedLeases = [
          ...activeLeases,
          { id: leaseId, acquiredAtMs: nowMs },
        ];
        inFlightLeases.set(clientKey, updatedLeases);

        let released = false;
        release = () => {
          if (released) return;
          released = true;
          const current = inFlightLeases.get(clientKey);
          if (!current) return;
          const remaining = current.filter((lease) => lease.id !== leaseId);
          if (remaining.length === 0) {
            inFlightLeases.delete(clientKey);
          } else {
            inFlightLeases.set(clientKey, remaining);
          }
        };
      }

      return { allowed: true, release, refundDaily };
    },
    tryClaimDaily(clientKey, { today, limits }) {
      return claimDailyInternal(clientKey, today, limits);
    },
    getDailyUsed,
  };
}
