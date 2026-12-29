export function isWindowExpired(
  windowStartMs: number,
  nowMs: number,
  windowMs: number,
): boolean {
  return nowMs < windowStartMs || nowMs - windowStartMs >= windowMs;
}

// Evicts expired entries first, then oldest entries (Map insertion order / FIFO)
// so distinct-key floods cannot blow up memory or wipe active throttled keys.
export function evictExpiredOrOldest<T>(
  map: Map<string, T>,
  maxKeys: number,
  isExpired: (entry: T) => boolean,
): void {
  if (map.size < maxKeys) return;
  for (const [key, entry] of map) {
    if (isExpired(entry)) map.delete(key);
  }
  while (map.size >= maxKeys) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

type RollingWindowEntry = { windowStartMs: number; count: number };

export function createRollingWindowCounter({
  windowMs,
  maxKeys,
}: {
  windowMs: number;
  maxKeys: number;
}) {
  const windows = new Map<string, RollingWindowEntry>();

  function getActive(
    key: string,
    nowMs: number,
  ): RollingWindowEntry | undefined {
    const existing = windows.get(key);
    if (!existing) return undefined;
    if (isWindowExpired(existing.windowStartMs, nowMs, windowMs)) {
      windows.delete(key);
      return undefined;
    }
    return existing;
  }

  function check(
    key: string,
    { nowMs = Date.now(), limit }: { nowMs?: number; limit: number },
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const active = getActive(key, nowMs);
    if (active && active.count >= limit) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((active.windowStartMs + windowMs - nowMs) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true };
  }

  function record(key: string, nowMs = Date.now()): void {
    const active = getActive(key, nowMs);
    if (active) {
      active.count += 1;
      return;
    }
    evictExpiredOrOldest(windows, maxKeys, (entry) =>
      isWindowExpired(entry.windowStartMs, nowMs, windowMs),
    );
    windows.set(key, { windowStartMs: nowMs, count: 1 });
  }

  function tryConsume(
    key: string,
    options: { nowMs?: number; limit: number },
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const nowMs = options.nowMs ?? Date.now();
    const result = check(key, { nowMs, limit: options.limit });
    if (!result.allowed) return result;
    record(key, nowMs);
    return { allowed: true };
  }

  return { check, record, tryConsume };
}
