import { z } from "zod";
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
});

function failure(code: FollowUpApiErrorCode, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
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
  try {
    // When forcePinned is unset, selectForFollowUp may return a switch prompt
    // without generating a brief; admit with "burst" first (still refusing
    // embeddings once daily caps are exhausted) and upgrade to a daily question
    // slot only once generation is actually proceeding.
    return await withReaderAccess(
      request.headers,
      { consume: forcePinned ? "question" : "burst" },
      async (client) => {
        const decision = await selectForFollowUp(client, {
          question,
          language,
          proceedingApiIds,
          forcePinned,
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

        if (!forcePinned) {
          const spendDecision = await authorizeReaderSession(
            client,
            request.headers,
            { consume: "question_upgrade" },
          );
          const spendRefusal = readerAccessRefusalResponse(spendDecision);
          if (spendRefusal) return spendRefusal;
        }

        const answer = await answerProceedings(client, {
          question,
          language,
          dossiers: decision.dossiers,
          matched: decision.matched,
          summaryMode: "none",
        });
        const personalQuota = await getPersonalDailyQuota(request.headers, {
          prisma: client,
        });
        return Response.json({
          kind: "answer",
          answer,
          ...(personalQuota ? { personalQuota } : {}),
        });
      },
    );
  } catch (cause) {
    console.error("Follow-up route failed", cause);
    return failure("generation_failed", "Brief generation failed.", 500);
  }
}
