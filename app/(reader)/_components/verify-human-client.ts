export type TurnstileErrorKind = "failed" | "unavailable";

type VerifyHumanApiResponse =
  | { kind: "verified" }
  | { error: { code: string; reason?: string; message: string } };

type ExchangeResult =
  | { ok: true }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; code: string | undefined; reason?: string };

export async function exchangeVerificationToken(
  token: string,
  signal: AbortSignal,
): Promise<ExchangeResult> {
  try {
    const response = await fetch("/api/verify-human", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal,
    });
    const payload = (await response
      .json()
      .catch(() => null)) as VerifyHumanApiResponse | null;

    if (!response.ok || !payload || "error" in payload) {
      return {
        ok: false,
        aborted: false,
        code: payload && "error" in payload ? payload.error.code : undefined,
        reason:
          payload && "error" in payload ? payload.error.reason : undefined,
      };
    }

    return { ok: true };
  } catch (cause) {
    if (
      signal.aborted ||
      (cause instanceof DOMException && cause.name === "AbortError")
    ) {
      return { ok: false, aborted: true };
    }
    return { ok: false, aborted: false, code: "network" };
  }
}
