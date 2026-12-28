import type { HeaderReader } from "./access-policy";

const THROTTLE_WINDOW_MS = 60_000;
const MAX_FAILED_UNLOCKS_PER_CLIENT = 10;
const MAX_DB_MISSES_GLOBAL = 120;
const MAX_THROTTLE_KEYS = 2_000;

type CounterWindow = { windowStartMs: number; count: number };

export type UnlockThrottleLimits = {
  windowMs?: number;
  maxPerClient?: number;
  maxGlobalDbMisses?: number;
  maxKeys?: number;
};

export type UnlockThrottle = {
  isThrottled(
    clientKey: string,
    options?: { nowMs?: number; checkGlobal?: boolean },
  ): boolean;
  recordFailure(
    clientKey: string,
    options?: { nowMs?: number; dbChecked?: boolean },
  ): boolean;
  clear(clientKey: string): void;
};

function isWindowExpired(
  window: CounterWindow,
  nowMs: number,
  windowMs: number,
): boolean {
  return (
    nowMs < window.windowStartMs || nowMs - window.windowStartMs >= windowMs
  );
}

function evictExpiredOrOldest(
  windows: Map<string, CounterWindow>,
  nowMs: number,
  windowMs: number,
  maxKeys: number,
): void {
  if (windows.size < maxKeys) return;
  for (const [key, entry] of windows) {
    if (isWindowExpired(entry, nowMs, windowMs)) windows.delete(key);
  }
  // Evict only the oldest entry (FIFO) so an attacker flooding distinct keys
  // cannot wipe all active per-client rate limits at once.
  while (windows.size >= maxKeys) {
    const oldest = windows.keys().next().value;
    if (oldest === undefined) break;
    windows.delete(oldest);
  }
}

export type BurstThrottle = {
  tryConsume(
    clientKey: string,
    options: { nowMs?: number; maxPerClient: number; maxGlobal: number },
  ): boolean;
};

export function createBurstThrottle(
  limits: { windowMs?: number; maxKeys?: number } = {},
): BurstThrottle {
  const windowMs = limits.windowMs ?? THROTTLE_WINDOW_MS;
  const maxKeys = limits.maxKeys ?? MAX_THROTTLE_KEYS;

  const clientWindows = new Map<string, CounterWindow>();
  let globalWindow: CounterWindow = { windowStartMs: 0, count: 0 };

  return {
    tryConsume(
      clientKey: string,
      {
        nowMs = Date.now(),
        maxPerClient,
        maxGlobal,
      }: { nowMs?: number; maxPerClient: number; maxGlobal: number },
    ): boolean {
      const existing = clientWindows.get(clientKey);
      const clientActive =
        existing !== undefined && !isWindowExpired(existing, nowMs, windowMs);
      if (existing !== undefined && !clientActive) {
        clientWindows.delete(clientKey);
      }
      if (clientActive && existing.count >= maxPerClient) return false;

      const globalActive = !isWindowExpired(globalWindow, nowMs, windowMs);
      if (globalActive && globalWindow.count >= maxGlobal) return false;

      if (clientActive) {
        existing.count += 1;
      } else {
        evictExpiredOrOldest(clientWindows, nowMs, windowMs, maxKeys);
        clientWindows.set(clientKey, { windowStartMs: nowMs, count: 1 });
      }

      if (globalActive) {
        globalWindow.count += 1;
      } else {
        globalWindow = { windowStartMs: nowMs, count: 1 };
      }

      return true;
    },
  };
}

export function createUnlockThrottle(
  limits: UnlockThrottleLimits = {},
): UnlockThrottle {
  const windowMs = limits.windowMs ?? THROTTLE_WINDOW_MS;
  const maxPerClient = limits.maxPerClient ?? MAX_FAILED_UNLOCKS_PER_CLIENT;
  const maxGlobalDbMisses = limits.maxGlobalDbMisses ?? MAX_DB_MISSES_GLOBAL;
  const maxKeys = limits.maxKeys ?? MAX_THROTTLE_KEYS;

  const clientWindows = new Map<string, CounterWindow>();
  let globalDbMissWindow: CounterWindow = { windowStartMs: 0, count: 0 };

  function evictIfNeeded(nowMs: number) {
    evictExpiredOrOldest(clientWindows, nowMs, windowMs, maxKeys);
  }

  return {
    isThrottled(
      clientKey: string,
      {
        nowMs = Date.now(),
        checkGlobal = false,
      }: { nowMs?: number; checkGlobal?: boolean } = {},
    ): boolean {
      const entry = clientWindows.get(clientKey);
      if (entry) {
        if (isWindowExpired(entry, nowMs, windowMs)) {
          clientWindows.delete(clientKey);
        } else if (entry.count >= maxPerClient) {
          return true;
        }
      }
      if (
        checkGlobal &&
        !isWindowExpired(globalDbMissWindow, nowMs, windowMs) &&
        globalDbMissWindow.count >= maxGlobalDbMisses
      ) {
        return true;
      }
      return false;
    },

    recordFailure(
      clientKey: string,
      {
        nowMs = Date.now(),
        dbChecked = false,
      }: { nowMs?: number; dbChecked?: boolean } = {},
    ): boolean {
      if (dbChecked) {
        if (isWindowExpired(globalDbMissWindow, nowMs, windowMs)) {
          globalDbMissWindow = { windowStartMs: nowMs, count: 1 };
        } else {
          globalDbMissWindow.count += 1;
        }
      }

      const existing = clientWindows.get(clientKey);
      if (!existing || isWindowExpired(existing, nowMs, windowMs)) {
        if (existing) clientWindows.delete(clientKey);
        evictIfNeeded(nowMs);
        clientWindows.set(clientKey, { windowStartMs: nowMs, count: 1 });
      } else {
        existing.count += 1;
      }

      return (
        (clientWindows.get(clientKey)?.count ?? 0) >= maxPerClient ||
        (dbChecked && globalDbMissWindow.count >= maxGlobalDbMisses)
      );
    },

    clear(clientKey: string): void {
      clientWindows.delete(clientKey);
    },
  };
}

const defaultThrottle = createUnlockThrottle();

// Use the rightmost X-Forwarded-For entry (appended by the trusted reverse proxy)
// rather than the client-spoofable leftmost value.
export function unlockClientKey(headers: HeaderReader): string {
  const forwarded = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const proxyClientIp = forwarded?.at(-1);
  const realIp = headers.get("x-real-ip")?.trim();
  return proxyClientIp || realIp || "local";
}

export function isUnlockThrottled(
  clientKey: string,
  options?: { nowMs?: number; checkGlobal?: boolean },
): boolean {
  return defaultThrottle.isThrottled(clientKey, options);
}

export function recordFailedUnlock(
  clientKey: string,
  options?: { nowMs?: number; dbChecked?: boolean },
): boolean {
  return defaultThrottle.recordFailure(clientKey, options);
}

export function clearFailedUnlock(clientKey: string): void {
  defaultThrottle.clear(clientKey);
}
