import type { ReaderRateLimitReason } from "./access-policy";

type ReaderRateLimitScope =
  | "invite_burst"
  | "invite_daily"
  | "global_daily"
  | "public_burst"
  | "public_daily"
  | "public_concurrency";

export type ReaderRateLimitDecision = {
  status: "rate_limited";
  scope: ReaderRateLimitScope;
  reason: ReaderRateLimitReason;
  retryAfterSeconds?: number;
};

export type ReaderSpendRefusal =
  ReaderRateLimitDecision | { status: "unauthorized" };

export type ReaderSpendGuard = () => Promise<void>;

export type ReaderSpendGuards = {
  // Verifies personal and global daily caps without consuming a slot.
  check: ReaderSpendGuard;
  // Atomically claims at most one personal and global daily slot (memoized).
  claim: ReaderSpendGuard;
  // Reports whether claim() succeeded and consumed a daily slot.
  didSpend: () => boolean;
};

// Thrown immediately before an uncached outbound provider call when a lazy
// daily quota or invite-activity check refuses spend. Callers must rethrow
// instead of turning it into a generic search or generation failure.
export class ReaderSpendRefusedError extends Error {
  constructor(readonly decision: ReaderSpendRefusal) {
    super(
      decision.status === "rate_limited"
        ? `Reader spend refused: ${decision.reason}`
        : "Reader spend refused: unauthorized",
    );
    this.name = "ReaderSpendRefusedError";
  }
}

export function createSpendGuards({
  check,
  claim,
}: {
  check: () => Promise<ReaderSpendRefusal | null>;
  claim: () => Promise<ReaderSpendRefusal | null>;
}): ReaderSpendGuards {
  let claimed: Promise<void> | null = null;
  let spent = false;

  return {
    claim: (): Promise<void> => {
      if (!claimed) {
        claimed = (async () => {
          const refusal = await claim();
          if (refusal) throw new ReaderSpendRefusedError(refusal);
          spent = true;
        })();
      }
      return claimed;
    },
    check: async (): Promise<void> => {
      if (claimed) {
        await claimed;
        return;
      }
      const refusal = await check();
      if (refusal) throw new ReaderSpendRefusedError(refusal);
    },
    didSpend: () => spent,
  };
}

export function rethrowSpendRefusal(cause: unknown): void {
  if (cause instanceof ReaderSpendRefusedError) throw cause;
}
