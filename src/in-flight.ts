const inFlight = new Map<string, Promise<unknown>>();

// Coalesce identical concurrent work by key. The entry clears when the work
// settles so a later request starts fresh, and a rejection reaches every
// caller sharing the promise.
export function singleFlight<T>(
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = run().finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}
