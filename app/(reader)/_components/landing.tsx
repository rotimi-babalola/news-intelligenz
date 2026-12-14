"use client";

import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing({ showSignOut = false }: { showSignOut?: boolean }) {
  return <LandingView {...useLanding()} showSignOut={showSignOut} />;
}
