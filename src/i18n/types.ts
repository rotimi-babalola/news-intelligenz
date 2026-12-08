export type Locale = "en" | "de";

export const LOCALES = ["en", "de"] as const;

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "de";
}

export const ERROR_CODES = [
  "empty",
  "network",
  "no_match",
  "invalid_request",
  "forbidden",
  "proceeding_missing",
  "search_failed",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type FollowUpApiErrorCode =
  | "invalid_request"
  | "forbidden"
  | "proceeding_missing"
  | "proceeding_not_found"
  | "search_failed"
  | "generation_failed";
