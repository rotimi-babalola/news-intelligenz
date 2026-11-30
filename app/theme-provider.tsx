"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  THEME_STORAGE_KEY,
  isTheme,
  resolveTheme,
  type Theme,
} from "../src/theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function readStoredTheme(): Theme | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : null;
  } catch {
    return null;
  }
}

function applyTheme(theme: Theme): void {
  const resolved = resolveTheme(theme, window.matchMedia(DARK_QUERY).matches);
  document.documentElement.dataset.theme = resolved;
}

type ThemeController = {
  theme: Theme;
  chooseTheme: (theme: Theme) => void;
};

const ThemeContext = createContext<ThemeController | null>(null);

export function useTheme(): ThemeController {
  const controller = useContext(ThemeContext);
  if (!controller) throw new Error("useTheme requires ThemeProvider");
  return controller;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Theme preference belongs to the persistent app shell, across route changes.
  const [theme, setTheme] = useState<Theme>("system");
  // The inline script already painted the stored theme; this ref keeps the
  // system listener and the first apply on the same value as that paint.
  const choiceRef = useRef<Theme>("system");

  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const stored = readStoredTheme();
    if (stored) {
      choiceRef.current = stored;
      setTheme(stored);
    }
    applyTheme(choiceRef.current);
    const onChange = () => applyTheme(choiceRef.current);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const chooseTheme = useCallback((next: Theme) => {
    choiceRef.current = next;
    setTheme(next);
    applyTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Private mode: the choice still holds for this visit.
    }
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, chooseTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}
