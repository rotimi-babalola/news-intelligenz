"use client";

import { useCallback, useEffect, useState } from "react";
import { isLocale, type Locale } from "./types";

const STORAGE_KEY = "klarantwort.language";

export function readStoredLocale(): Locale | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isLocale(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function rememberLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Private mode: the toggle still works for this visit.
  }
}

export type LanguageController = {
  language: Locale;
  chooseLanguage: (locale: Locale) => void;
};

export function useLanguage(initial: Locale = "en"): LanguageController {
  const [language, setLanguage] = useState(initial);

  useEffect(() => {
    const stored = readStoredLocale();
    if (stored) setLanguage(stored);
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    return () => {
      document.documentElement.lang = "en";
    };
  }, [language]);

  const chooseLanguage = useCallback((locale: Locale) => {
    setLanguage(locale);
    rememberLocale(locale);
  }, []);

  return { language, chooseLanguage };
}
