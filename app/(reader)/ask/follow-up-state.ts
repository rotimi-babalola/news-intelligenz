import { z } from "zod";
import type { FollowUpErrorCode, Locale } from "../../../src/i18n";
import {
  resolveRateLimitReason,
  type ReaderRateLimitReason,
} from "../../../src/reader/access-policy";
import {
  FOLLOW_UP_API_ERROR_CODES,
  type SwitchCandidate,
} from "../../../src/reader/follow-up";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";
import { PROCEEDING_API_ID_PATTERN } from "../../../src/reader/selection";

export type FollowUpTurn = {
  id: number;
  question: string;
  answer: ReaderGroupedAnswer;
  // Set when the reader declined a switch prompt so the rendered turn explains
  // why the question was checked against the pinned proceeding(s).
  declinedCandidate?: SwitchCandidate;
};

type PendingFollowUp = {
  question: string;
  forcePinned: boolean;
  declinedCandidate?: SwitchCandidate;
  // Set when retrying an existing failed turn card in place.
  replaceTurnId?: number;
};

type FollowUpActivity =
  | {
      status: "idle";
      error: FollowUpErrorCode | null;
      rateLimitReason?: ReaderRateLimitReason;
      failed?: PendingFollowUp;
    }
  | {
      status: "submitting";
      requestId: number;
      pending: PendingFollowUp;
    }
  | {
      status: "switch_prompted";
      question: string;
      candidate: SwitchCandidate;
    };

type FollowUpState = {
  draft: string;
  turns: FollowUpTurn[];
  activity: FollowUpActivity;
  clearedOnReload: boolean;
};

type FollowUpAction =
  | { type: "draftChanged"; value: string }
  | { type: "submitRequested"; requestId: number }
  | { type: "retryRequested"; requestId: number }
  | { type: "turnRetryRequested"; requestId: number; turnId: number }
  | { type: "requestAnswered"; requestId: number; answer: ReaderGroupedAnswer }
  | {
      type: "requestPromptedSwitch";
      requestId: number;
      candidate: SwitchCandidate;
    }
  | { type: "switchDeclined"; requestId: number }
  | {
      type: "requestFailed";
      requestId: number;
      error: FollowUpErrorCode;
      rateLimitReason?: ReaderRateLimitReason;
    }
  | { type: "reloadCleared" }
  | { type: "dismissReloadNotice" };

type ParsedPersonalQuota = { remaining: number; limit: number };

type ParsedFollowUpResponse =
  | {
      kind: "answer";
      answer: ReaderGroupedAnswer;
      personalQuota?: ParsedPersonalQuota;
    }
  | { kind: "switch"; candidate: SwitchCandidate }
  | {
      kind: "error";
      error: FollowUpErrorCode;
      rateLimitReason?: ReaderRateLimitReason;
    };

const languageSchema = z.enum(["en", "de"]);
const confidenceSchema = z.enum(["supported", "partial", "abstain"]);

const switchCandidateSchema = z.object({
  apiId: z.string().regex(PROCEEDING_API_ID_PATTERN),
  title: z.string().nullable(),
  type: z.string().nullable(),
  typeLang: z.literal("de").optional(),
}) satisfies z.ZodType<SwitchCandidate>;

const readerClaimSchema = z.object({
  text: z.string(),
  citation: z.object({
    kind: z.enum(["document", "step"]),
    label: z.string(),
    url: z.string(),
    lang: z.literal("de").optional(),
  }),
});

const readerAnswerSchema = z.object({
  language: languageSchema,
  status: confidenceSchema,
  shortAnswer: z.array(readerClaimSchema).optional(),
  context: z.array(readerClaimSchema).optional(),
  timeline: z.array(readerClaimSchema).optional(),
  unresolved: z.array(readerClaimSchema).optional(),
  missing: z.array(z.string()).optional(),
  limitation: z.string().nullable(),
});

const readerSectionSchema = z.object({
  proceeding: z.object({
    apiId: z.string().min(1),
    title: z.string().nullable(),
    type: z.string().nullable(),
    typeLang: z.literal("de").optional(),
    deliberationState: z.string().nullable(),
    lastActivity: z.string().nullable(),
    documentUrl: z.string().optional(),
  }),
  reason: z.enum([
    "answered",
    "partial",
    "missing_fact",
    "abstain",
    "unprocessed_document",
    "unknown_stage",
    "generation_failed",
    "provider_busy",
  ]),
  answer: readerAnswerSchema,
});

const readerGroupedAnswerSchema = z.object({
  language: languageSchema,
  status: confidenceSchema,
  matched: z.number(),
  sections: z.array(readerSectionSchema),
  limitation: z.string().nullable(),
}) satisfies z.ZodType<ReaderGroupedAnswer>;

const personalQuotaSchema = z.object({
  remaining: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});

const followUpSuccessSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("switch"),
    candidate: switchCandidateSchema,
  }),
  z.object({
    kind: z.literal("answer"),
    answer: readerGroupedAnswerSchema,
    personalQuota: personalQuotaSchema.optional(),
  }),
]);

const followUpErrorSchema = z.object({
  error: z.object({
    code: z.unknown(),
    reason: z.unknown().optional(),
  }),
});

export function initialFollowUpState(): FollowUpState {
  return {
    draft: "",
    turns: [],
    activity: { status: "idle", error: null },
    clearedOnReload: false,
  };
}

function toFollowUpErrorCode(code: unknown): FollowUpErrorCode {
  return (
    FOLLOW_UP_API_ERROR_CODES.find((known) => known === code) ??
    "generation_failed"
  );
}

// Validates the untrusted HTTP JSON boundary before dispatching into the
// reducer so malformed 200 payloads degrade cleanly instead of crashing UI.
export function parseFollowUpResponse(
  ok: boolean,
  payload: unknown,
): ParsedFollowUpResponse {
  const errorPayload = followUpErrorSchema.safeParse(payload);
  if (!ok || errorPayload.success) {
    const error = toFollowUpErrorCode(
      errorPayload.success ? errorPayload.data.error.code : undefined,
    );
    const rawReason = errorPayload.success
      ? errorPayload.data.error.reason
      : undefined;
    const rateLimitReason =
      error === "rate_limited" ? resolveRateLimitReason(rawReason) : undefined;
    return {
      kind: "error",
      error,
      ...(rateLimitReason ? { rateLimitReason } : {}),
    };
  }
  const parsed = followUpSuccessSchema.safeParse(payload);
  if (!parsed.success) return { kind: "error", error: "generation_failed" };
  return parsed.data;
}

function normalizePathAndSearch(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

// Pure reload-detection policy so navigation timing edge cases (including URL
// fragments and client-side App Router transitions) are unit-testable.
export function shouldShowReloadNotice({
  hadStoredTurns,
  hasWrittenInDocument,
  navigationType,
  navigationUrl,
  currentUrl,
}: {
  hadStoredTurns: boolean;
  hasWrittenInDocument: boolean;
  navigationType: string | undefined;
  navigationUrl: string | undefined;
  currentUrl: string;
}): boolean {
  if (!hadStoredTurns || hasWrittenInDocument || navigationType !== "reload")
    return false;
  if (!navigationUrl) return false;
  const navKey = normalizePathAndSearch(navigationUrl);
  const currentKey = normalizePathAndSearch(currentUrl);
  return navKey !== null && navKey === currentKey;
}

export function isCalmFollowUpNotice(error: FollowUpErrorCode): boolean {
  return error === "rate_limited" || error === "service_paused";
}

export function buildSwitchHref({
  question,
  candidateApiId,
  language,
}: {
  question: string;
  candidateApiId: string;
  language: Locale;
}): string {
  const params = new URLSearchParams({
    q: question.trim(),
    l: language,
    p: candidateApiId,
  });
  return `/ask?${params.toString()}`;
}

export function followUpReducer(
  state: FollowUpState,
  action: FollowUpAction,
): FollowUpState {
  switch (action.type) {
    case "draftChanged":
      return {
        ...state,
        draft: action.value,
        activity:
          state.activity.status === "switch_prompted" ||
          (state.activity.status === "idle" && state.activity.error)
            ? { status: "idle", error: null }
            : state.activity,
      };

    case "submitRequested": {
      if (state.activity.status === "submitting") return state;
      const question = state.draft.trim();
      if (!question) {
        return {
          ...state,
          activity: { status: "idle", error: "empty" },
        };
      }
      return {
        ...state,
        clearedOnReload: false,
        activity: {
          status: "submitting",
          requestId: action.requestId,
          pending: { question, forcePinned: false },
        },
      };
    }

    case "retryRequested": {
      if (state.activity.status !== "idle" || !state.activity.failed)
        return state;
      return {
        ...state,
        clearedOnReload: false,
        activity: {
          status: "submitting",
          requestId: action.requestId,
          pending: state.activity.failed,
        },
      };
    }

    case "turnRetryRequested": {
      if (state.activity.status === "submitting") return state;
      const turn = state.turns.find((item) => item.id === action.turnId);
      if (!turn) return state;
      return {
        ...state,
        clearedOnReload: false,
        activity: {
          status: "submitting",
          requestId: action.requestId,
          pending: {
            question: turn.question,
            forcePinned: true,
            replaceTurnId: turn.id,
            ...(turn.declinedCandidate
              ? { declinedCandidate: turn.declinedCandidate }
              : {}),
          },
        },
      };
    }

    case "requestAnswered": {
      if (
        state.activity.status !== "submitting" ||
        state.activity.requestId !== action.requestId
      )
        return state;
      const { pending } = state.activity;
      const turns =
        pending.replaceTurnId !== undefined
          ? state.turns.map((turn) =>
              turn.id === pending.replaceTurnId
                ? { ...turn, answer: action.answer }
                : turn,
            )
          : [
              ...state.turns,
              {
                id: action.requestId,
                question: pending.question,
                answer: action.answer,
                ...(pending.declinedCandidate
                  ? { declinedCandidate: pending.declinedCandidate }
                  : {}),
              },
            ];
      const shouldClearDraft =
        pending.replaceTurnId === undefined &&
        state.draft.trim() === pending.question;
      return {
        ...state,
        draft: shouldClearDraft ? "" : state.draft,
        turns,
        activity: { status: "idle", error: null },
      };
    }

    case "requestPromptedSwitch": {
      if (
        state.activity.status !== "submitting" ||
        state.activity.requestId !== action.requestId ||
        state.activity.pending.replaceTurnId !== undefined
      )
        return state;
      return {
        ...state,
        activity: {
          status: "switch_prompted",
          question: state.activity.pending.question,
          candidate: action.candidate,
        },
      };
    }

    case "switchDeclined": {
      if (state.activity.status !== "switch_prompted") return state;
      return {
        ...state,
        activity: {
          status: "submitting",
          requestId: action.requestId,
          pending: {
            question: state.activity.question,
            forcePinned: true,
            declinedCandidate: state.activity.candidate,
          },
        },
      };
    }

    case "requestFailed": {
      if (
        state.activity.status !== "submitting" ||
        state.activity.requestId !== action.requestId
      )
        return state;
      const { pending } = state.activity;
      return {
        ...state,
        draft:
          pending.replaceTurnId === undefined ? pending.question : state.draft,
        activity: {
          status: "idle",
          error: action.error,
          ...(action.error === "rate_limited"
            ? { rateLimitReason: action.rateLimitReason ?? "capacity" }
            : {}),
          failed: pending,
        },
      };
    }

    case "reloadCleared":
      return { ...state, clearedOnReload: true };

    case "dismissReloadNotice":
      return { ...state, clearedOnReload: false };
  }
}
