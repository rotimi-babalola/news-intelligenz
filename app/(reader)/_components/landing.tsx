"use client";

import { LandingView } from "./landing-view";
import { useLanding } from "./use-landing";

export function Landing() {
  return <LandingView {...useLanding()} />;
}
