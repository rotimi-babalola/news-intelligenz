import { z } from "zod";
import { database } from "../../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  PROCEEDING_SELECTION_LIMIT,
} from "../../../../src/dip/constants";
import {
  authorizeReaderSession,
  getPersonalDailyQuota,
} from "../../../../src/reader/access";
import {
  answerProceedings,
  selectForFollowUp,
} from "../../../../src/reader/ask";
import type { TurnstileVerifier } from "../../../../src/reader/bot-verification";
import type { FollowUpApiErrorCode } from "../../../../src/reader/follow-up";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
} from "../../../../src/reader/selection";
import {
  readerAccessRefusalResponse,
  readPreflightedReaderJson,
  withReaderAccess,
} from "../../reader-access-response";

const bodySchema = z.object({
  question: z.string().trim().min(1).max(MAX_BRIEF_QUESTION_LENGTH),
  language: z.enum(["en", "de"]),
  // Up to PROCEEDING_SELECTION_LIMIT (20) rather than MULTI_PROCEEDING_LIMIT (3)
  // so follow-ups on a "Show all" (`a=1`) /ask page keep every shown proceeding
  // pinned. Deduplicated after cap check to bound request payload size.
  proceedingApiIds: z
    .array(z.string().max(20).regex(PROCEEDING_API_ID_PATTERN))
    .min(1)
    .max(PROCEEDING_SELECTION_LIMIT)
    .transform((ids) => [...new Set(ids)]),
  forcePinned: z.boolean().optional(),
  turnstileToken: z.string().optional(),
});

type FollowUpHandlerDeps = {
  database: typeof database;
  authorize: typeof authorizeReaderSession;
  selectForFollowUp: typeof selectForFollowUp;
  answerProceedings: typeof answerProceedings;
  getPersonalDailyQuota: typeof getPersonalDailyQuota;
  verifyTurnstile?: TurnstileVerifier;
};

const defaultDeps: FollowUpHandlerDeps = {
  database,
  authorize: authorizeReaderSession,
  selectForFollowUp,
  answerProceedings,
  getPersonalDailyQuota,
};

function failure(code: FollowUpApiErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function handleFollowUpPost(
  request: Request,
  deps: FollowUpHandlerDeps = defaultDeps,
) {
  const body = await readPreflightedReaderJson(request);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.data);
  if (!parsed.success) {
    return failure(
      "invalid_request",
      "Enter a question of up to 1,000 characters for the pinned proceeding.",
      400,
    );
  }

  const { question, language, proceedingApiIds, forcePinned } = parsed.data;
  // Admit upfront (burst, plus concurrency in public mode) and charge lazily:
  // selectForFollowUp uses check-only when !forcePinned so switch prompts
  // stay free, and answerProceedings claims at most one daily slot before
  // the first uncached provider call. The !spendGuard fallback keeps custom
  // or stubbed authorize callers working with burst -> upgrade.
  return withReaderAccess(
    request.headers,
    {
      consume: forcePinned ? "question" : "burst",
      lazySpend: true,
      getDatabase: deps.database,
      authorize: deps.authorize,
      botVerification: {
        request,
        turnstileToken: parsed.data.turnstileToken,
        verifier: deps.verifyTurnstile,
      },
      onError: (cause) => {
        console.error("Follow-up route failed", cause);
        return failure("generation_failed", "Brief generation failed.", 500);
      },
    },
    async (client, spendGuard) => {
      const decision = await deps.selectForFollowUp(client, {
        question,
        language,
        proceedingApiIds,
        forcePinned,
        beforeSpend: forcePinned ? spendGuard?.claim : spendGuard?.check,
      });
      if (decision.kind === "error")
        return failure(
          decision.code,
          decision.message,
          askErrorHttpStatus(decision.code),
        );
      if (decision.kind === "switch")
        return Response.json({
          kind: "switch",
          candidate: decision.candidate,
        });

      if (!spendGuard && !forcePinned) {
        const spendDecision = await deps.authorize(client, request.headers, {
          consume: "question_upgrade",
        });
        const spendRefusal = readerAccessRefusalResponse(spendDecision);
        if (spendRefusal) return spendRefusal;
      }

      const answer = await deps.answerProceedings(client, {
        question,
        language,
        dossiers: decision.dossiers,
        matched: decision.matched,
        summaryMode: "none",
        beforeSpend: spendGuard?.claim,
      });
      const personalQuota = await deps.getPersonalDailyQuota(request.headers, {
        prisma: client,
      });
      return Response.json({
        kind: "answer",
        answer,
        ...(personalQuota ? { personalQuota } : {}),
      });
    },
  );
}
