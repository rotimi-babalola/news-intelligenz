// Creates a scoped coalescer so independent callers never collide on keys.
// Each entry clears when the work settles so later requests start fresh, and a
// rejection reaches every caller sharing the promise.
export function createSingleFlight() {
  const inFlight = new Map<string, Promise<unknown>>();
  const pendingGuard = new Map<string, Promise<void>>();

  const singleFlight = function singleFlight<T>(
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

  // Serializes the cache-check + beforeSpend leader step per key so concurrent
  // cache misses charge beforeSpend at most once and coalesce onto the leader's
  // work, while a refused leader never poisons an uncapped concurrent sibling.
  singleFlight.guarded = async function guarded<T>(
    key: string,
    {
      check,
      beforeSpend,
      run,
    }: {
      check?: () => Promise<{ hit: true; value: NoInfer<T> } | { hit: false }>;
      beforeSpend?: () => Promise<void>;
      run: () => Promise<T>;
    },
  ): Promise<T> {
    for (;;) {
      const existing = inFlight.get(key);
      if (existing) return existing as Promise<T>;

      const waiting = pendingGuard.get(key);
      if (waiting) {
        await waiting;
        continue;
      }

      let settleGuard!: () => void;
      const guardPromise = new Promise<void>((resolve) => {
        settleGuard = resolve;
      });
      pendingGuard.set(key, guardPromise);

      let work: Promise<T>;
      try {
        if (check) {
          const cached = await check();
          if (cached.hit) return cached.value;
        }
        await beforeSpend?.();
        work = run().finally(() => {
          if (inFlight.get(key) === work) inFlight.delete(key);
        });
        inFlight.set(key, work);
      } finally {
        if (pendingGuard.get(key) === guardPromise) pendingGuard.delete(key);
        settleGuard();
      }
      return work;
    }
  };

  return singleFlight;
}
