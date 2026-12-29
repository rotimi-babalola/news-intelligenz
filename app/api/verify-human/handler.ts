import { z } from "zod";
import {
  isSameOriginRequest,
  readAccessMode,
} from "../../../src/reader/access-policy";
import {
  enforcePublicBotVerification,
  type TurnstileVerifier,
  type VerificationBurstThrottle,
} from "../../../src/reader/bot-verification";
import { readBoundedJsonBody } from "../../../src/reader/request-body";
import {
  payloadTooLargeResponse,
  readerAccessErrorResponse,
  withSetCookie,
} from "../reader-access-response";

const bodySchema = z.object({
  token: z.string().min(1).max(2048),
});

type VerifyHumanDeps = {
  verifier?: TurnstileVerifier;
  burstThrottle?: VerificationBurstThrottle;
  env?: Record<string, string | undefined>;
  nowMs?: number;
};

export async function handleVerifyHumanPost(
  request: Request,
  deps: VerifyHumanDeps = {},
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return readerAccessErrorResponse("forbidden");
  }

  const env = deps.env ?? process.env;
  if (readAccessMode(env) === "disabled") {
    return readerAccessErrorResponse("service_paused");
  }

  const body = await readBoundedJsonBody(request);
  if (!body.ok && body.reason === "too_large") {
    return payloadTooLargeResponse();
  }

  const parsed = bodySchema.safeParse(body.ok ? body.data : null);
  const verification = await enforcePublicBotVerification(request, {
    turnstileToken: parsed.success ? parsed.data.token : "",
    allowCookie: false,
    env,
    nowMs: deps.nowMs,
    verifier: deps.verifier,
    burstThrottle: deps.burstThrottle,
  });
  if (!verification.ok) {
    return verification.response;
  }

  return withSetCookie(
    Response.json({ kind: "verified" }, { status: 200 }),
    verification.setCookie,
  );
}
