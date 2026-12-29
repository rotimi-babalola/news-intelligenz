"use client";

import type { PersonalDailyQuota } from "../../../src/reader/access";
import type { PageBotVerificationState } from "../../../src/reader/bot-verification";
import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing({
  showSignOut = false,
  paused = false,
  initialQuota = null,
  verification = { status: "not_required" },
}: {
  showSignOut?: boolean;
  paused?: boolean;
  initialQuota?: PersonalDailyQuota | null;
  verification?: PageBotVerificationState;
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
