// Creates a scoped coalescer so independent callers never collide on keys.
// Each entry clears when the work settles so later requests start fresh, and a
// rejection reaches every caller sharing the promise.
export function createSingleFlight() {
  const inFlight = new Map<string, Promise<unknown>>();
  return function singleFlight<T>(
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
  };
}
