import {
  MULTI_PROCEEDING_LIMIT,
  PROCEEDING_EVIDENCE_FLOOR,
  PROCEEDING_SELECTION_LIMIT,
} from "../dip/constants";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { strongestFirst } from "../dip/search/dossier-builders";

export const PROCEEDING_API_ID_PATTERN = /^\d+$/;

export type AskErrorCode =
  "no_match" | "proceeding_missing" | "proceeding_not_found" | "search_failed";

export type AskSelection =
  | { kind: "selected"; dossiers: Dossier[]; matched: number }
  | { kind: "error"; code: AskErrorCode; message: string };

type SelectionRequest = {
  language: BriefLanguage;
  // Omitted means the server resolves the capped set in reading order.
  proceedingApiIds?: string[];
  // Lifts the reading-length cap for the reader's "show all" request.
  all?: boolean;
};

// HTTP status code for each selection error so /api/select and /api/ask agree.
export function askErrorHttpStatus(code: AskErrorCode): number {
  return code === "search_failed" ? 503 : 404;
}

// Parse repeated `p` query parameters into unique numeric proceeding IDs capped
// at the reading-length limit.
export function parseProceedingApiIds(
  value: string | string[] | undefined,
): string[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return [
    ...new Set(values.filter((item) => PROCEEDING_API_ID_PATTERN.test(item))),
  ].slice(0, MULTI_PROCEEDING_LIMIT);
}

// Everything a reader's question legitimately matches, before the reading
// length cap. The page states this count; it must never be derived from the
// sections rendered.
function aboveFloor(dossiers: Dossier[], language: BriefLanguage) {
  const floor = PROCEEDING_EVIDENCE_FLOOR[language];
  return dossiers.filter(
    (dossier) =>
      !dossier.parentMissing && dossier.ranking.strongestEvidence >= floor,
  );
}

// Every proceeding an answer can show: above the evidence floor plus anything
// the reader pinned, strongest first. A pin below the floor still counts, so
// "show all" is the union of what the reader selected and what else matched.
function matchedProceedings(
  dossiers: Dossier[],
  language: BriefLanguage,
  pinned: Dossier[] = [],
) {
  const byId = new Map<string, Dossier>();
  for (const dossier of [...aboveFloor(dossiers, language), ...pinned])
    byId.set(dossier.apiId, dossier);
  return [...byId.values()].sort(strongestFirst);
}

// Resolves requested pinned proceeding IDs in strongest-evidence order,
// returning a typed error when the pin list is empty, missing, or orphaned.
export function resolvePinnedDossiers(
  dossiers: Dossier[],
  pinnedApiIds: string[],
  notFoundMessage: string,
):
  | { ok: true; dossiers: Dossier[] }
  | {
      ok: false;
      error: {
        kind: "error";
        code: "proceeding_not_found" | "proceeding_missing";
        message: string;
      };
    } {
  const requested = [...new Set(pinnedApiIds)];
  if (!requested.length) {
    return {
      ok: false,
      error: {
        kind: "error",
        code: "proceeding_not_found",
        message: notFoundMessage,
      },
    };
  }
  const byId = new Map(dossiers.map((dossier) => [dossier.apiId, dossier]));
  const found: Dossier[] = [];
  for (const id of requested) {
    const dossier = byId.get(id);
    if (!dossier)
      return {
        ok: false,
        error: {
          kind: "error",
          code: "proceeding_not_found",
          message: notFoundMessage,
        },
      };
    if (dossier.parentMissing)
      return {
        ok: false,
        error: {
          kind: "error",
          code: "proceeding_missing",
          message:
            "The proceeding record for this timeline is missing; no explainer can be offered.",
        },
      };
    found.push(dossier);
  }
  return { ok: true, dossiers: found.sort(strongestFirst) };
}

// Pure selection over search results, so the route, the cold page and the
// tests share one path without a database. Ranked by strongest evidence rather
// than the composite score: on the 2026-11-30 calibration matrix the step,
// recency and activity weights moved the labelled proceeding down in 6 of 13
// cases and never up.
export function selectAnswer(
  dossiers: Dossier[],
  { language, proceedingApiIds, all = false }: SelectionRequest,
): AskSelection {
  const requested = [...new Set(proceedingApiIds ?? [])];

  if (requested.length) {
    const resolved = resolvePinnedDossiers(
      dossiers,
      requested,
      `One of the selected proceedings was not among the top ${PROCEEDING_SELECTION_LIMIT} results for this question. Try a question closer to its title.`,
    );
    if (!resolved.ok) return resolved.error;
    // "Show all" keeps the pins and adds the rest, so the count and the
    // sections the reader sees always describe the same set.
    const matches = matchedProceedings(dossiers, language, resolved.dossiers);
    return {
      kind: "selected",
      dossiers: all ? matches : resolved.dossiers,
      matched: matches.length,
    };
  }

  const answerable = dossiers.filter((dossier) => !dossier.parentMissing);
  const candidates = matchedProceedings(answerable, language);
  const included = all
    ? candidates
    : candidates.slice(0, MULTI_PROCEEDING_LIMIT);
  if (included.length)
    return { kind: "selected", dossiers: included, matched: candidates.length };
  if (answerable.length)
    // `below_floor` abstains with the existing limitation copy rather than
    // asking the reader to choose.
    return { kind: "selected", dossiers: [], matched: 0 };
  if (dossiers.some((dossier) => dossier.parentMissing))
    return {
      kind: "error",
      code: "proceeding_missing",
      message:
        "The proceeding record for this timeline is missing; no explainer can be offered.",
    };
  return {
    kind: "error",
    code: "no_match",
    message: "No proceeding matched this question.",
  };
}

type ScopeToggle =
  | { kind: "show_all"; count: number }
  | { kind: "show_top"; count: number }
  | { kind: "show_selected"; count: number };

// Decides which scope toggle link (if any) appears beside the match count.
// Pinned URLs return to the selected proceeding(s) rather than mislabelling
// them as "top" matches.
export function resolveScopeToggle({
  all,
  pinnedCount,
  shown,
  matched,
}: {
  all: boolean;
  pinnedCount: number;
  shown: number;
  matched: number;
}): ScopeToggle | null {
  if (!all && shown < matched) {
    return { kind: "show_all", count: matched };
  }
  const defaultCount = pinnedCount > 0 ? pinnedCount : MULTI_PROCEEDING_LIMIT;
  if (all && shown > defaultCount && matched > defaultCount) {
    return pinnedCount > 0
      ? { kind: "show_selected", count: pinnedCount }
      : { kind: "show_top", count: MULTI_PROCEEDING_LIMIT };
  }
  return null;
}
