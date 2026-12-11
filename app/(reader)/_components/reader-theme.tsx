"use client";

import type { Theme } from "../../../src/theme";
import { useTheme } from "../../theme-provider";
import { ThemeMenu } from "./theme-menu";

type ReaderThemeProps = {
  label: string;
  labels: Record<Theme, string>;
};

// The theme choice belongs to the persistent app shell, so /ask and /source
// reuse the same stored preference and system listener as the landing page.
export function ReaderTheme({ label, labels }: ReaderThemeProps) {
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
