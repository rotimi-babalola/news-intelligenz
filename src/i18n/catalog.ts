import type { ReaderRateLimitReason } from "../reader/access-policy";
import type { ErrorCode, Locale } from "./types";
import de from "./dictionaries/de.json" with { type: "json" };
import en from "./dictionaries/en.json" with { type: "json" };

export type LandingMessages = Omit<typeof en.landing, "errors"> & {
  // Every error code needs copy in both languages.
  errors: Record<ErrorCode, string>;
};
export type AccessMessages = typeof en.access;
export type AskMessages = typeof en.ask;
export type DisclaimerMessages = typeof en.disclaimer;
export type QuotaMessages = Omit<typeof en.quota, "rateLimits"> & {
  rateLimits: Record<ReaderRateLimitReason, string>;
};
export type SourceMessages = typeof en.source;
export type Messages = Omit<typeof en, "landing" | "quota"> & {
  landing: LandingMessages;
  quota: QuotaMessages;
};

export const messages: Record<Locale, Messages> = { en, de };
