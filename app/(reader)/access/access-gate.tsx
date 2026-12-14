"use client";

import type { Locale } from "../../../src/i18n";
import type { AccessErrorCode } from "./access-state";
import { AccessView } from "./access-view";
import { useAccess } from "./use-access";

export function AccessGate({
  nextPath,
  initialError,
  initialLocale,
  hasActiveSession,
  paused = false,
}: {
  nextPath: string;
  initialError: AccessErrorCode | null;
  initialLocale: Locale;
  hasActiveSession: boolean;
  paused?: boolean;
}) {
  return (
    <AccessView
      {...useAccess({
        nextPath,
        initialError,
        initialLocale,
        hasActiveSession,
        paused,
      })}
    />
  );
}
