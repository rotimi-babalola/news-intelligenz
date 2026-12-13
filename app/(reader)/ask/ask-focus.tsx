"use client";

import { useEffect } from "react";
import { shouldFocusAskTarget } from "./focus-policy";

type AskFocusProps = {
  targetId: string;
};

// Lands keyboard focus on /ask's heading after navigation without stealing
// focus from hash links or elements the reader has already focused.
export function AskFocus({ targetId }: AskFocusProps) {
  useEffect(() => {
    if (
      !shouldFocusAskTarget({
        activeTag: document.activeElement?.tagName ?? null,
        hash: window.location.hash,
      })
    ) {
      return;
    }
    document.getElementById(targetId)?.focus({ preventScroll: true });
  }, [targetId]);

  return null;
}
