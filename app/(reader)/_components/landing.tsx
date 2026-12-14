"use client";

import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing({
  showSignOut = false,
  paused = false,
}: {
  showSignOut?: boolean;
  paused?: boolean;
}) {
  return (
    <LandingView
      {...useLanding({ paused })}
      showSignOut={showSignOut}
      paused={paused}
    />
  );
}
