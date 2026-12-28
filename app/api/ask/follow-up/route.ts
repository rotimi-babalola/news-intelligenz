import { z } from "zod";
import { database } from "../../../../src/db";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  PROCEEDING_SELECTION_LIMIT,
} from "../../../../src/dip/constants";
import { authorizeReaderSession } from "../../../../src/reader/access";
import {
  answerProceedings,
  selectForFollowUp,
} from "../../../../src/reader/ask";
import type { FollowUpApiErrorCode } from "../../../../src/reader/follow-up";
import { readBoundedJsonBody } from "../../../../src/reader/request-body";
import {
  askErrorHttpStatus,
  PROCEEDING_API_ID_PATTERN,
} from "../../../../src/reader/selection";
import {
  payloadTooLargeResponse,
  preflightReaderApiRequest,
  readerAccessRefusalResponse,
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
  const preflight = preflightReaderApiRequest(request);
  if (preflight) return preflight;

  const body = await readBoundedJsonBody(request);
  if (!body.ok && body.reason === "too_large") return payloadTooLargeResponse();
  const parsed = bodySchema.safeParse(body.ok ? body.data : null);
  if (!parsed.success) {
    return failure(
      "invalid_request",
      "Enter a question of up to 1,000 characters for the pinned proceeding.",
      400,
    );
  }

  const { question, language, proceedingApiIds, forcePinned } = parsed.data;
  let prisma: ReturnType<typeof database> | undefined;
  try {
    const client = database();
    prisma = client;
    // When forcePinned is unset, selectForFollowUp may return a switch prompt
    // without generating a brief; admit with "burst" first (still refusing
    // embeddings once daily caps are exhausted) and consume a daily question
    // slot only once generation is actually proceeding.
    const preDecision = await authorizeReaderSession(client, request.headers, {
      consume: forcePinned ? "question" : "burst",
    });
    const preRefusal = readerAccessRefusalResponse(preDecision);
    if (preRefusal) return preRefusal;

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
        { consume: "question", countBurst: false },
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
    return Response.json({
      kind: "answer",
      answer,
    });
  } catch (cause) {
    console.error("Follow-up route failed", cause);
    return failure("generation_failed", "Brief generation failed.", 500);
  } finally {
    await prisma?.$disconnect();
  }
}
