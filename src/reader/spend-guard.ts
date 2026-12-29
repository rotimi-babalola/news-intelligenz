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

export type ReaderSpendGuard = () => Promise<void>;

export type PublicSpendGuard = {
  // Verifies personal and global daily caps without consuming a slot.
  check: ReaderSpendGuard;
  // Atomically claims at most one personal and global daily slot (memoized).
  claim: ReaderSpendGuard;
};

// Thrown immediately before an uncached outbound provider call when a lazy
// public-mode daily quota check refuses spend. Callers must rethrow instead of
// turning it into a generic search or generation failure.
export class ReaderSpendRefusedError extends Error {
  constructor(readonly decision: ReaderRateLimitDecision) {
    super(`Reader spend refused: ${decision.reason}`);
    this.name = "ReaderSpendRefusedError";
  }
}

export function rethrowSpendRefusal(cause: unknown): void {
  if (cause instanceof ReaderSpendRefusedError) throw cause;
}
