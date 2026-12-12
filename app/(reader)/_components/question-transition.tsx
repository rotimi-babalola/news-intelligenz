import { ViewTransition, type ReactNode } from "react";

// Shared-element boundary carrying the reader's question between the landing
// hero input and /ask's question heading. `default="none"` prevents unrelated
// transitions from animating; `share` activates only when both endpoints pair.
export function QuestionTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition name="ask-question" share="question-morph" default="none">
      {children}
    </ViewTransition>
  );
}
