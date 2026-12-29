"use client";

import type { PersonalDailyQuota } from "../../../src/reader/access";
import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing({
  showSignOut = false,
  paused = false,
  initialQuota = null,
}: {
  showSignOut?: boolean;
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
}) {
  return (
    <LandingView
      {...useLanding({ paused, initialQuota })}
      showSignOut={showSignOut}
      paused={paused}
      initialQuota={initialQuota}
    />
  );
}
