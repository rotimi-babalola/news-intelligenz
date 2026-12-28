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
