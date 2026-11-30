import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../constants";
import type { BriefLanguage, Dossier } from "../explain/types";

// Strongest evidence first, then the api id so the order is stable.
const strongestFirst = (a: Dossier, b: Dossier) =>
  b.ranking.strongestEvidence - a.ranking.strongestEvidence ||
  a.apiId.localeCompare(b.apiId, "en", { numeric: true });

export type ProceedingSelection =
  | { kind: "selected"; dossiers: Dossier[] }
  | { kind: "below_floor" }
  | { kind: "parent_missing" }
  | { kind: "no_match" };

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
    .sort(strongestFirst)
    .slice(0, MULTI_PROCEEDING_LIMIT);
  if (included.length) return { kind: "selected", dossiers: included };
  if (answerable.length) return { kind: "below_floor" };
  return dossiers.some((dossier) => dossier.parentMissing)
    ? { kind: "parent_missing" }
    : { kind: "no_match" };
}

// Reader-supplied ids must all rank in the search results. The order is the
// same as a cold request, so the answer does not depend on the URL's parameter
// order.
export function requestedProceedings(
  dossiers: Dossier[],
  requested: string[],
): Dossier[] | null {
  const included = requested
    .flatMap((id) => {
      const dossier = dossiers.find((item) => item.apiId === id);
      return dossier ? [dossier] : [];
    })
    .sort(strongestFirst);
  return included.length === requested.length ? included : null;
}
