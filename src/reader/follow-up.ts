import {
  FOLLOW_UP_PINNED_EVIDENCE_FLOOR,
  FOLLOW_UP_SWITCH_CANDIDATE_FLOOR,
  FOLLOW_UP_SWITCH_MARGIN,
} from "../dip/constants";
import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { strongestFirst } from "../dip/search/dossier-builders";
import { localizeProceedingType } from "./dip-labels";
import { resolvePinnedDossiers, type AskErrorCode } from "./selection";

export const FOLLOW_UP_API_ERROR_CODES = [
  "invalid_request",
  "forbidden",
  "unauthorized",
  "rate_limited",
  "service_paused",
  "proceeding_missing",
  "proceeding_not_found",
  "search_failed",
  "generation_failed",
] as const;

export type FollowUpApiErrorCode = (typeof FOLLOW_UP_API_ERROR_CODES)[number];

// /ask follow-ups stay hidden by default until real reader feedback guides a
// dedicated follow-up experience; set ASK_FOLLOW_UPS=1 (or "true") to enable.
export function areAskFollowUpsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.ASK_FOLLOW_UPS?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

export function askAbstainHref(followUpsEnabled: boolean): string {
  return followUpsEnabled ? "#follow-up" : "/";
}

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
  | {
      kind: "error";
      code: Exclude<AskErrorCode, "no_match">;
      message: string;
    };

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
  const resolved = resolvePinnedDossiers(
    pinnedDossiers,
    pinnedApiIds,
    "One of the pinned proceedings could not be found.",
  );
  if (!resolved.ok) return resolved.error;

  const pinned = resolved.dossiers;
  const pinnedStrongest = pinned[0]?.ranking.strongestEvidence ?? 0;

  if (!forcePinned) {
    const pinnedSet = new Set(pinned.map((dossier) => dossier.apiId));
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
