import { FOLLOW_UP_API_ERROR_CODES } from "../reader/follow-up";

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
  "unauthorized",
  "rate_limited",
  "service_paused",
  "proceeding_missing",
  "search_failed",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const FOLLOW_UP_ERROR_CODES = [
  "empty",
  "network",
  ...FOLLOW_UP_API_ERROR_CODES,
] as const;

export type FollowUpErrorCode = (typeof FOLLOW_UP_ERROR_CODES)[number];
