import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
} from "../constants";
import type { BriefLanguage, Dossier } from "../explain/types";

// Strongest evidence first, then the api id so the order is stable.
const strongestFirst = (a: Dossier, b: Dossier) =>
  b.ranking.strongestEvidence - a.ranking.strongestEvidence ||
  a.apiId.localeCompare(b.apiId, "en", { numeric: true });

type ProceedingSelection =
  | { kind: "selected"; dossiers: Dossier[]; matched: number }
  | { kind: "below_floor" }
  | { kind: "parent_missing" }
  | { kind: "no_match" };

// Everything a reader's question legitimately matches, before the reading
// length cap. The page states this count; it must never be derived from the
// sections rendered.
export function aboveFloor(dossiers: Dossier[], language: BriefLanguage) {
  const floor = PROCEEDING_EVIDENCE_FLOOR[language];
  return dossiers.filter(
    (dossier) =>
      !dossier.parentMissing && dossier.ranking.strongestEvidence >= floor,
  );
}

// Every proceeding an answer can show: above the evidence floor plus anything
// the reader pinned, strongest first. A pin below the floor still counts, so
// "show all" is the union of what the reader selected and what else matched.
export function matchedProceedings(
  dossiers: Dossier[],
  language: BriefLanguage,
  pinned: Dossier[] = [],
) {
  const byId = new Map<string, Dossier>();
  for (const dossier of [...aboveFloor(dossiers, language), ...pinned])
    byId.set(dossier.apiId, dossier);
  return [...byId.values()].sort(strongestFirst);
}

// Dossiers arrive in composite search order. Orphan timelines have no
// proceeding to answer from, so they stay out. Ranked by strongest evidence
// rather than the composite score: on the 2026-11-30 calibration matrix the
// step, recency and activity weights moved the labelled proceeding down in 6 of
// 13 cases and never up.
export function selectProceedings(
  dossiers: Dossier[],
  language: BriefLanguage,
  { all = false }: { all?: boolean } = {},
): ProceedingSelection {
  const answerable = dossiers.filter((dossier) => !dossier.parentMissing);
  const candidates = matchedProceedings(answerable, language);
  const included = all
    ? candidates
    : candidates.slice(0, MULTI_PROCEEDING_LIMIT);
  if (included.length)
    return { kind: "selected", dossiers: included, matched: candidates.length };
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
