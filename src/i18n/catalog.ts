import type { ErrorCode, Locale } from "./types";
import de from "./dictionaries/de.json";
import en from "./dictionaries/en.json";

// German deliberately carries no record note: the note explains that the
// record is German and the answer is English, which only applies in English.
export type LandingMessages = Omit<
  typeof en.landing,
  "recordNote" | "errors"
> & {
  recordNote: string | null;
  // Every error code needs copy in both languages.
  errors: Record<ErrorCode, string>;
};
export type AskMessages = typeof en.ask;
export type Messages = Omit<typeof en, "landing"> & {
  landing: LandingMessages;
};

export const messages: Record<Locale, Messages> = { en, de };
