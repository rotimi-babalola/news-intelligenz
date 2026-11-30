export type Theme = "system" | "light" | "dark";

type ResolvedTheme = "light" | "dark";

export const THEMES = ["system", "light", "dark"] as const;

export const THEME_STORAGE_KEY = "klarantwort.theme";

export function isTheme(value: unknown): value is Theme {
  return value === "system" || value === "light" || value === "dark";
}

export function resolveTheme(
  choice: Theme,
  prefersDark: boolean,
): ResolvedTheme {
  return choice === "system" ? (prefersDark ? "dark" : "light") : choice;
}

// Runs in <head> before first paint, so it cannot import resolveTheme above.
// test/theme.test.ts keeps the two in step.
export const THEME_SCRIPT = `(function(){var s;try{s=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)})}catch(e){}var c=s==="light"||s==="dark"?s:"system";var d=window.matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.dataset.theme=c==="system"?(d?"dark":"light"):c})()`;
