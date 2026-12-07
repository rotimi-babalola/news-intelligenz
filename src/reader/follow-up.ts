import {
  FOLLOW_UP_PINNED_EVIDENCE_FLOOR,
  FOLLOW_UP_SWITCH_CANDIDATE_FLOOR,
  FOLLOW_UP_SWITCH_MARGIN,
} from "../dip/constants";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { localizeProceedingType } from "./dip-labels";
import { strongestFirst, type AskErrorCode } from "./selection";

export type SwitchCandidate = {
  apiId: string;
  // The DIP title is German until a reviewed translation exists.
  title: string | null;
  type: string | null;
  // Set when `type` falls back to the stored German value in English UI.
  typeLang?: "de";
};

export type FollowUpDecision =
  | { kind: "answer"; dossiers: Dossier[]; matched: number }
  | { kind: "switch"; candidate: SwitchCandidate }
  | { kind: "error"; code: AskErrorCode; message: string };

type FollowUpDecisionInput = {
  pinnedApiIds: string[];
  pinnedDossiers: Dossier[];
  globalDossiers: Dossier[];
  language: BriefLanguage;
  // True once the reader explicitly declined a switch prompt for this question.
  forcePinned?: boolean;
};

function toSwitchCandidate(
  dossier: Dossier,
  language: BriefLanguage,
): SwitchCandidate {
  const type = localizeProceedingType(dossier.type, language);
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: type?.text ?? null,
    ...(type?.lang ? { typeLang: type.lang } : {}),
  };
}

// Pure follow-up routing over scoped pinned dossiers and global dossiers.
// Never replaces the pinned proceeding silently: either answers from the pinned
// records (abstaining when none clear the pinned evidence floor) or proposes an
// explicit switch when a non-pinned proceeding clears both the calibrated floor
// and margin for the question's language.
export function decideFollowUp({
  pinnedApiIds,
  pinnedDossiers,
  globalDossiers,
  language,
  forcePinned = false,
}: FollowUpDecisionInput): FollowUpDecision {
  const requested = [...new Set(pinnedApiIds)];
  const byId = new Map(
    pinnedDossiers.map((dossier) => [dossier.apiId, dossier]),
  );

  const found: Dossier[] = [];
  for (const id of requested) {
    const dossier = byId.get(id);
    if (!dossier)
      return {
        kind: "error",
        code: "proceeding_not_found",
        message: "One of the pinned proceedings could not be found.",
      };
    if (dossier.parentMissing)
      return {
        kind: "error",
        code: "proceeding_missing",
        message:
          "The proceeding record for this timeline is missing; no explainer can be offered.",
      };
    found.push(dossier);
  }

  const pinned = found.sort(strongestFirst);
  const pinnedStrongest = pinned[0]?.ranking.strongestEvidence ?? 0;

  if (!forcePinned) {
    const pinnedSet = new Set(requested);
    const [topOther] = globalDossiers
      .filter(
        (dossier) => !dossier.parentMissing && !pinnedSet.has(dossier.apiId),
      )
      .sort(strongestFirst);
    if (
      topOther &&
      topOther.ranking.strongestEvidence >=
        FOLLOW_UP_SWITCH_CANDIDATE_FLOOR[language] &&
      topOther.ranking.strongestEvidence - pinnedStrongest >=
        FOLLOW_UP_SWITCH_MARGIN[language]
    ) {
      return {
        kind: "switch",
        candidate: toSwitchCandidate(topOther, language),
      };
    }
  }

  const floor = FOLLOW_UP_PINNED_EVIDENCE_FLOOR[language];
  const answerable = pinned.filter(
    (dossier) =>
      dossier.evidence.length > 0 && dossier.ranking.strongestEvidence >= floor,
  );
  return {
    kind: "answer",
    dossiers: answerable,
    matched: answerable.length,
  };
}
