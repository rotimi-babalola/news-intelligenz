"use client";

import type { Theme } from "../../../src/theme";
import { useTheme } from "../../theme-provider";
import { ThemeMenu } from "../_components/theme-menu";

type AskThemeProps = {
  label: string;
  labels: Record<Theme, string>;
};

// The theme choice belongs to the persistent app shell, so the answer page
// reuses the same stored preference and system listener as the landing.
export function AskTheme({ label, labels }: AskThemeProps) {
  const { theme, chooseTheme } = useTheme();
  return (
    <ThemeMenu
      theme={theme}
      label={label}
      labels={labels}
      onChange={chooseTheme}
    />
  );
}
