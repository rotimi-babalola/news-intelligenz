"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { clearLandingDraft } from "../_components/landing-draft";

type HomeLinkProps = {
  className?: string;
  children: ReactNode;
};

// Explicit return links to / ("Ask another question" or the brand wordmark)
// clear the saved question draft so deliberate new visits start empty.
export function HomeLink({ className, children }: HomeLinkProps) {
  return (
    <Link className={className} href="/" onClick={() => clearLandingDraft()}>
      {children}
    </Link>
  );
}
