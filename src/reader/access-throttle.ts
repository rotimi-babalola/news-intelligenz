import type { HeaderReader } from "./access-policy";

const THROTTLE_WINDOW_MS = 60_000;
const MAX_FAILED_UNLOCKS_PER_CLIENT = 10;
const MAX_FAILED_UNLOCKS_GLOBAL = 30;
const MAX_THROTTLE_KEYS = 2_000;

type CounterWindow = { windowStartMs: number; count: number };

const clientWindows = new Map<string, CounterWindow>();
let globalWindow: CounterWindow = { windowStartMs: 0, count: 0 };

function isWindowExpired(window: CounterWindow, nowMs: number): boolean {
  return nowMs - window.windowStartMs >= THROTTLE_WINDOW_MS;
}

// Use the rightmost X-Forwarded-For entry (appended by the trusted reverse proxy)
// rather than the client-spoofable leftmost value, backed by a global ceiling.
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
  nowMs = Date.now(),
): boolean {
  if (
    !isWindowExpired(globalWindow, nowMs) &&
    globalWindow.count >= MAX_FAILED_UNLOCKS_GLOBAL
  ) {
    return true;
  }
  const entry = clientWindows.get(clientKey);
  if (!entry) return false;
  if (isWindowExpired(entry, nowMs)) {
    clientWindows.delete(clientKey);
    return false;
  }
  return entry.count >= MAX_FAILED_UNLOCKS_PER_CLIENT;
}

export function recordFailedUnlock(
  clientKey: string,
  nowMs = Date.now(),
): boolean {
  if (isWindowExpired(globalWindow, nowMs)) {
    globalWindow = { windowStartMs: nowMs, count: 1 };
  } else {
    globalWindow.count += 1;
  }

  if (clientWindows.size >= MAX_THROTTLE_KEYS) {
    for (const [key, entry] of clientWindows) {
      if (isWindowExpired(entry, nowMs)) clientWindows.delete(key);
    }
    if (clientWindows.size >= MAX_THROTTLE_KEYS) clientWindows.clear();
  }

  const entry = clientWindows.get(clientKey);
  if (!entry || isWindowExpired(entry, nowMs)) {
    clientWindows.set(clientKey, { windowStartMs: nowMs, count: 1 });
  } else {
    entry.count += 1;
  }

  return (
    globalWindow.count >= MAX_FAILED_UNLOCKS_GLOBAL ||
    (clientWindows.get(clientKey)?.count ?? 0) >= MAX_FAILED_UNLOCKS_PER_CLIENT
  );
}

export function clearFailedUnlock(clientKey: string): void {
  clientWindows.delete(clientKey);
}
