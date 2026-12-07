import type { Locale } from "../../../src/i18n";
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

const KNOWN_ERROR_CODES = [
  "invalid_request",
  "forbidden",
  "proceeding_missing",
  "proceeding_not_found",
  "search_failed",
  "generation_failed",
] as const;

type FollowUpErrorCode =
  "empty" | "network" | (typeof KNOWN_ERROR_CODES)[number];

type FollowUpActivity =
  | {
      status: "idle";
      error: FollowUpErrorCode | null;
      failedQuestion: string | null;
      failedDeclinedCandidate?: SwitchCandidate;
    }
  | {
      status: "submitting";
      requestId: number;
      question: string;
      declinedCandidate?: SwitchCandidate;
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
  nextRequestId: number;
  clearedOnReload: boolean;
};

type FollowUpAction =
  | { type: "draftChanged"; value: string }
  | { type: "submitRequested" }
  | { type: "retryRequested" }
  | { type: "requestAnswered"; requestId: number; answer: ReaderGroupedAnswer }
  | {
      type: "requestPromptedSwitch";
      requestId: number;
      candidate: SwitchCandidate;
    }
  | { type: "switchDeclined" }
  | { type: "requestFailed"; requestId: number; error: FollowUpErrorCode }
  | { type: "reloadCleared" }
  | { type: "dismissReloadNotice" };

export function initialFollowUpState(): FollowUpState {
  return {
    draft: "",
    turns: [],
    activity: { status: "idle", error: null, failedQuestion: null },
    nextRequestId: 1,
    clearedOnReload: false,
  };
}

export function toFollowUpErrorCode(code: unknown): FollowUpErrorCode {
  if (
    typeof code === "string" &&
    (KNOWN_ERROR_CODES as readonly string[]).includes(code)
  )
    return code as FollowUpErrorCode;
  return "generation_failed";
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
          state.activity.status === "idle" && state.activity.error
            ? { status: "idle", error: null, failedQuestion: null }
            : state.activity,
      };

    case "submitRequested": {
      if (state.activity.status === "submitting") return state;
      const question = state.draft.trim();
      if (!question) {
        return {
          ...state,
          activity: { status: "idle", error: "empty", failedQuestion: null },
        };
      }
      const requestId = state.nextRequestId;
      return {
        ...state,
        nextRequestId: requestId + 1,
        clearedOnReload: false,
        activity: { status: "submitting", requestId, question },
      };
    }

    case "retryRequested": {
      if (state.activity.status !== "idle" || !state.activity.failedQuestion)
        return state;
      const requestId = state.nextRequestId;
      return {
        ...state,
        nextRequestId: requestId + 1,
        clearedOnReload: false,
        activity: {
          status: "submitting",
          requestId,
          question: state.activity.failedQuestion,
          ...(state.activity.failedDeclinedCandidate
            ? { declinedCandidate: state.activity.failedDeclinedCandidate }
            : {}),
        },
      };
    }

    case "requestAnswered": {
      if (
        state.activity.status !== "submitting" ||
        state.activity.requestId !== action.requestId
      )
        return state;
      const turn: FollowUpTurn = {
        id: action.requestId,
        question: state.activity.question,
        answer: action.answer,
        ...(state.activity.declinedCandidate
          ? { declinedCandidate: state.activity.declinedCandidate }
          : {}),
      };
      return {
        ...state,
        draft: "",
        turns: [...state.turns, turn],
        activity: { status: "idle", error: null, failedQuestion: null },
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
          question: state.activity.question,
          candidate: action.candidate,
        },
      };
    }

    case "switchDeclined": {
      if (state.activity.status !== "switch_prompted") return state;
      const requestId = state.nextRequestId;
      return {
        ...state,
        nextRequestId: requestId + 1,
        activity: {
          status: "submitting",
          requestId,
          question: state.activity.question,
          declinedCandidate: state.activity.candidate,
        },
      };
    }

    case "requestFailed": {
      if (
        state.activity.status !== "submitting" ||
        state.activity.requestId !== action.requestId
      )
        return state;
      return {
        ...state,
        draft: state.activity.question,
        activity: {
          status: "idle",
          error: action.error,
          failedQuestion: state.activity.question,
          ...(state.activity.declinedCandidate
            ? { failedDeclinedCandidate: state.activity.declinedCandidate }
            : {}),
        },
      };
    }

    case "reloadCleared":
      return { ...state, clearedOnReload: true };

    case "dismissReloadNotice":
      return { ...state, clearedOnReload: false };
  }
}
