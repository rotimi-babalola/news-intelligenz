import type { AnswerConfidence } from "../dip/explain/types";

// The reader-facing outcome of one section. Order in the union is reading
// order, not precedence; sectionReason holds the precedence. `generation_failed`
// and `provider_busy` are produced by the caller, not derived from a brief.
export type SectionReason =
  | "answered"
  | "partial"
  | "missing_fact"
  | "unprocessed_document"
  | "unknown_stage"
  | "generation_failed"
  | "provider_busy"
  | "abstain";

// The reasons a generated brief can produce. The two failure reasons are owned
// by the caller, so the derivation can never return them.
export type DerivedSectionReason = Exclude<
  SectionReason,
  "generation_failed" | "provider_busy"
>;

export type ReasonInput = {
  confidence: AnswerConfidence;
  claimCount: number;
  missing: number;
  hasDocumentReference: boolean;
  hasPageEvidence: boolean;
  stageClaimCount: number;
  deliberationState: string | null;
};

// The first gap a reader can act on wins: document text missing from the
// evidence outranks a prose limitation, and a named missing fact outranks a
// bare "partial". A stage the record does not document is its own outcome,
// because "the stage is not recorded" is different from "the answer is
// incomplete".
export function sectionReason({
  confidence,
  claimCount,
  missing,
  hasDocumentReference,
  hasPageEvidence,
  stageClaimCount,
  deliberationState,
}: ReasonInput): DerivedSectionReason {
  if (confidence === "abstain" || claimCount === 0) return "abstain";
  if (hasDocumentReference && !hasPageEvidence) return "unprocessed_document";
  if (!deliberationState && stageClaimCount === 0) return "unknown_stage";
  if (missing > 0) return "missing_fact";
  if (confidence === "partial") return "partial";
  return "answered";
}
