import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../constants";
import type { BriefLanguage, Dossier } from "../explain/types";

export type ProceedingSelection =
  | { kind: "selected"; dossiers: Dossier[] }
  | { kind: "none"; dossiers: Dossier[] };

// Dossiers arrive in composite search order. Orphan timelines have no
// proceeding to answer from, so they stay out. Ranked by strongest evidence
// rather than the composite score: on the 2026-11-30 calibration matrix the
// step, recency and activity weights moved the labelled proceeding down in 6 of
// 13 cases and never up.
export function selectProceedings(
  dossiers: Dossier[],
  language: BriefLanguage,
): ProceedingSelection {
  const answerable = dossiers.filter((dossier) => !dossier.parentMissing);
  const floor = PROCEEDING_EVIDENCE_FLOOR[language];
  const included = answerable
    .filter((dossier) => dossier.ranking.strongestEvidence >= floor)
    .sort(
      (a, b) =>
        b.ranking.strongestEvidence - a.ranking.strongestEvidence ||
        a.apiId.localeCompare(b.apiId, "en", { numeric: true }),
    )
    .slice(0, MULTI_PROCEEDING_LIMIT);
  return included.length
    ? { kind: "selected", dossiers: included }
    : { kind: "none", dossiers: answerable };
}
