import { PROCEEDING_SELECTION_LIMIT } from "../dip/constants";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import {
  matchedProceedings,
  requestedProceedings,
  selectProceedings,
} from "../dip/search/selection";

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

// Pure selection over search results, so the route, the cold page and the
// tests share one path without a database.
export function selectAnswer(
  dossiers: Dossier[],
  { language, proceedingApiIds, all = false }: SelectionRequest,
): AskSelection {
  const requested = [...new Set(proceedingApiIds ?? [])];

  if (requested.length) {
    // shortcut: a pinned proceeding must still rank in this search; a follow-up
    // phrased far from the record gets proceeding_not_found. Retrieve within the
    // pinned proceeding when the reader thread needs the pin to survive any
    // follow-up.
    const pinned = requestedProceedings(dossiers, requested);
    if (!pinned)
      return {
        kind: "error",
        code: "proceeding_not_found",
        message: `One of the selected proceedings was not among the top ${PROCEEDING_SELECTION_LIMIT} results for this question. Try a question closer to its title.`,
      };
    // "Show all" keeps the pins and adds the rest, so the count and the
    // sections the reader sees always describe the same set.
    const matches = matchedProceedings(dossiers, language, pinned);
    return {
      kind: "selected",
      dossiers: all ? matches : pinned,
      matched: matches.length,
    };
  }

  const selection = selectProceedings(dossiers, language, { all });
  if (selection.kind === "parent_missing")
    return {
      kind: "error",
      code: "proceeding_missing",
      message:
        "The proceeding record for this timeline is missing; no explainer can be offered.",
    };
  if (selection.kind === "no_match")
    return {
      kind: "error",
      code: "no_match",
      message: "No proceeding matched this question.",
    };
  // `below_floor` abstains with the existing limitation copy rather than asking
  // the reader to choose.
  return selection.kind === "selected"
    ? selection
    : { kind: "selected", dossiers: [], matched: 0 };
}
