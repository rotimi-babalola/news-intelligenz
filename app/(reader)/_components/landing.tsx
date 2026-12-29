"use client";

import type { PersonalDailyQuota } from "../../../src/reader/access";
import type { LandingVerificationProp } from "./landing-state";
import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing({
  showSignOut = false,
  paused = false,
  initialQuota = null,
  verification = { status: "none" },
}: {
  showSignOut?: boolean;
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
  verification?: LandingVerificationProp;
}) {
  return (
    <LandingView
      {...useLanding({ paused, initialQuota, verification })}
      showSignOut={showSignOut}
      paused={paused}
      initialQuota={initialQuota}
    />
  );
}
