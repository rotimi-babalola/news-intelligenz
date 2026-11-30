import type { Candidate } from "../feed";
import type { SearchProvider } from "../search";
import type { Feed } from "../sources";

export function providerBudget(
  provider: SearchProvider,
  override?: number,
): number {
  if (override !== undefined) return override;
  const raw =
    process.env[
      provider === "exa"
        ? "SEARCH_EXA_MONTHLY_CALL_BUDGET"
        : "SEARCH_TAVILY_MONTHLY_CALL_BUDGET"
    ];
  const parsed = raw ? Number(raw) : NaN;
  // Default 186 covers six daily queries for a 31-day month.
  return Number.isFinite(parsed) && (parsed as number) >= 0
    ? Math.floor(parsed as number)
    : 186;
}

export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function summarizeFeed(feed: Feed, candidates: Candidate[], limit = 3) {
  const valid = candidates.filter((c) => !c.errors.length).length;
  return {
    feed: feed.id,
    publisher: feed.publisher,
    url: feed.url,
    entries: candidates.length,
    valid,
    invalid: candidates.length - valid,
    languages: [...new Set(candidates.map((c) => c.language))],
    firstHeadlines: candidates
      .slice(0, limit)
      .map((c) => ({ headline: c.headline, url: c.originalUrl })),
  };
}

export function isPermanentFailure(reason: string): boolean {
  return (
    reason.includes("not permitted") ||
    reason.includes("Blocked") ||
    reason.includes("Unsupported")
  );
}

