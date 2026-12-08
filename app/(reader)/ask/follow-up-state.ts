import {
  FOLLOW_UP_API_ERROR_CODES,
  type FollowUpErrorCode,
  type Locale,
} from "../../../src/i18n/types";
import type { SwitchCandidate } from "../../../src/reader/follow-up";
import type { ReaderGroupedAnswer } from "../../../src/reader/grouped";

export type FollowUpTurn = {
  id: number;
  question: string;
  answer: ReaderGroupedAnswer;
  // Set when the reader declined a switch prompt so the rendered turn explains
  // why the question was checked against the pinned proceeding(s).
  declinedCandidate?: SwitchCandidate;
};

export type PendingFollowUp = {
  question: string;
  declinedCandidate?: SwitchCandidate;
  // Set when retrying an existing failed turn card in place.
  replaceTurnId?: number;
};

type FollowUpActivity =
  | {
      status: "idle";
      error: FollowUpErrorCode | null;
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
  | { type: "requestFailed"; requestId: number; error: FollowUpErrorCode }
  | { type: "reloadCleared" }
  | { type: "dismissReloadNotice" };

type ParsedFollowUpResponse =
  | { kind: "answer"; answer: ReaderGroupedAnswer }
  | { kind: "switch"; candidate: SwitchCandidate }
  | { kind: "error"; error: FollowUpErrorCode };

export function initialFollowUpState(): FollowUpState {
  return {
    draft: "",
    turns: [],
    activity: { status: "idle", error: null },
    clearedOnReload: false,
  };
}

export function toFollowUpErrorCode(code: unknown): FollowUpErrorCode {
  return (
    FOLLOW_UP_API_ERROR_CODES.find((known) => known === code) ??
    "generation_failed"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Validates the untrusted HTTP JSON boundary before dispatching into the
// reducer so a malformed 200 payload degrades cleanly instead of crashing UI.
export function parseFollowUpResponse(
  ok: boolean,
  payload: unknown,
): ParsedFollowUpResponse {
  if (!ok || !isRecord(payload) || "error" in payload) {
    const code =
      isRecord(payload) && isRecord(payload.error)
        ? payload.error.code
        : undefined;
    return { kind: "error", error: toFollowUpErrorCode(code) };
  }
  if (
    payload.kind === "switch" &&
    isRecord(payload.candidate) &&
    typeof payload.candidate.apiId === "string"
  ) {
    return {
      kind: "switch",
      candidate: payload.candidate as SwitchCandidate,
    };
  }
  if (
    payload.kind === "answer" &&
    isRecord(payload.answer) &&
    Array.isArray(payload.answer.sections)
  ) {
    return {
      kind: "answer",
      answer: payload.answer as ReaderGroupedAnswer,
    };
  }
  return { kind: "error", error: "generation_failed" };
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
          pending: { question },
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
        state.activity.requestId !== action.requestId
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
