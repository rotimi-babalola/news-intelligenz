import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { defaultFetch } from "../url-safety";
import {
  formatHttpOnlyCookie,
  isSecureRequest,
  parseCookieValue,
  positiveEnvInt,
  readAccessMode,
  readerRateLimitErrorJson,
  type HeaderReader,
} from "./access-policy";
import { createRollingWindowCounter } from "./bounded-window";
import { extractClientIp, extractClientKey } from "./client-identity";
import { readPublicClientLimits } from "./public-limiter";

export const READER_VERIFICATION_COOKIE = "klarantwort_verified";
export const TURNSTILE_EXPECTED_ACTION = "reader_ask";
export const DEFAULT_TURNSTILE_SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TURNSTILE_SITEVERIFY_TIMEOUT_MS = 10_000;
const TURNSTILE_TOKEN_MAX_LENGTH = 2048;
const MIN_VERIFICATION_SECRET_LENGTH = 32;
const DEFAULT_VERIFICATION_TTL_SECONDS = 1800;
const MAX_VERIFICATION_TTL_SECONDS = 86_400;
const VERIFICATION_COOKIE_VERSION = "v1";
const BASE64URL_MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BURST_WINDOW_MS = 60_000;
const MAX_BURST_KEYS = 5_000;
const MAX_SITEVERIFY_BODY_BYTES = 16_384;

type BotVerificationErrorCode =
  "verification_required" | "verification_failed" | "verification_unavailable";

const BOT_VERIFICATION_MESSAGES: Record<BotVerificationErrorCode, string> = {
  verification_required: "Please complete the human verification check first.",
  verification_failed: "Human verification failed. Please try again.",
  verification_unavailable:
    "Human verification is temporarily unavailable. Please try again later.",
};

function botVerificationErrorJson(code: BotVerificationErrorCode) {
  return {
    body: {
      error: {
        code,
        message: BOT_VERIFICATION_MESSAGES[code],
      },
    },
    status: 403 as const,
  };
}

export type ActiveBotVerificationConfig = {
  status: "active";
  siteKey: string;
  secretKey: string;
  expectedHostnames: Set<string>;
  verificationSecret: string;
  ttlSeconds: number;
  siteverifyUrl: string;
};

type BotVerificationConfig =
  | { status: "inactive" }
  | { status: "bypassed" }
  | { status: "misconfigured"; missing: string[] }
  | ActiveBotVerificationConfig;

function parseSiteverifyUrl(raw: string | undefined): string | null {
  const candidate = raw?.trim() || DEFAULT_TURNSTILE_SITEVERIFY_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:") return parsed.toString();
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function parseExpectedHostnames(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(",")) {
    const host = part.trim().toLowerCase();
    if (host) set.add(host);
  }
  return set;
}

function isBypassEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.READER_BOT_VERIFICATION_BYPASS?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

export function readBotVerificationConfig(
  env: Record<string, string | undefined> = process.env,
): BotVerificationConfig {
  if (readAccessMode(env) !== "public") return { status: "inactive" };
  if (isBypassEnabled(env)) return { status: "bypassed" };

  const siteKey = env.TURNSTILE_SITE_KEY?.trim() ?? "";
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  const expectedHostnames = parseExpectedHostnames(
    env.TURNSTILE_EXPECTED_HOSTNAMES,
  );
  const verificationSecret = env.READER_VERIFICATION_SECRET?.trim() ?? "";
  const siteverifyUrl = parseSiteverifyUrl(env.TURNSTILE_SITEVERIFY_URL);
  const ttlSeconds = positiveEnvInt(
    env.READER_VERIFICATION_TTL_SECONDS,
    DEFAULT_VERIFICATION_TTL_SECONDS,
    MAX_VERIFICATION_TTL_SECONDS,
  );

  const missing: string[] = [];
  if (!siteKey) missing.push("TURNSTILE_SITE_KEY");
  if (!secretKey) missing.push("TURNSTILE_SECRET_KEY");
  if (expectedHostnames.size === 0) {
    missing.push("TURNSTILE_EXPECTED_HOSTNAMES");
  }
  if (verificationSecret.length < MIN_VERIFICATION_SECRET_LENGTH) {
    missing.push("READER_VERIFICATION_SECRET");
  }
  if (!siteverifyUrl) missing.push("TURNSTILE_SITEVERIFY_URL");

  if (missing.length > 0 || !siteverifyUrl) {
    return { status: "misconfigured", missing };
  }

  return {
    status: "active",
    siteKey,
    secretKey,
    expectedHostnames,
    verificationSecret,
    ttlSeconds,
    siteverifyUrl,
  };
}

export function isTurnstileActive(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return readBotVerificationConfig(env).status === "active";
}

function computeCookieMac(payload: string, verificationSecret: string): Buffer {
  return createHmac("sha256", verificationSecret).update(payload).digest();
}

export function signVerificationCookie(
  clientKey: string,
  config: Pick<
    ActiveBotVerificationConfig,
    "verificationSecret" | "ttlSeconds"
  >,
  nowMs = Date.now(),
): string {
  const expiresAt = Math.floor(nowMs / 1000) + config.ttlSeconds;
  const payload = `${VERIFICATION_COOKIE_VERSION}.${expiresAt}.${clientKey}`;
  const mac = computeCookieMac(payload, config.verificationSecret).toString(
    "base64url",
  );
  return `${VERIFICATION_COOKIE_VERSION}.${expiresAt}.${mac}`;
}

export function verifyVerificationCookie(
  cookieValue: string | null | undefined,
  clientKey: string,
  config: Pick<ActiveBotVerificationConfig, "verificationSecret">,
  nowMs = Date.now(),
): boolean {
  if (!cookieValue) return false;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return false;
  const [version, expiresRaw, macRaw] = parts;
  if (
    version !== VERIFICATION_COOKIE_VERSION ||
    !expiresRaw ||
    !/^\d+$/.test(expiresRaw) ||
    !macRaw ||
    !BASE64URL_MAC_PATTERN.test(macRaw)
  ) {
    return false;
  }
  const expiresAt = Number.parseInt(expiresRaw, 10);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Math.floor(nowMs / 1000)
  ) {
    return false;
  }
  const providedMac = Buffer.from(macRaw, "base64url");
  if (providedMac.length !== 32) return false;
  const expectedMac = computeCookieMac(
    `${version}.${expiresRaw}.${clientKey}`,
    config.verificationSecret,
  );
  if (providedMac.length !== expectedMac.length) return false;
  return timingSafeEqual(providedMac, expectedMac);
}

export function buildVerificationCookieHeader(
  value: string,
  ttlSeconds: number,
  secure: boolean,
): string {
  return formatHttpOnlyCookie(
    READER_VERIFICATION_COOKIE,
    value,
    ttlSeconds,
    secure,
  );
}

export function buildClearVerificationCookieHeader(secure: boolean): string {
  return formatHttpOnlyCookie(READER_VERIFICATION_COOKIE, "", 0, secure);
}

function remoteIpForSiteverify(clientKey: string): string | undefined {
  if (isIP(clientKey) === 4) return clientKey;
  if (clientKey.endsWith("::/64")) {
    const network = clientKey.slice(0, -3);
    return isIP(network) === 6 ? network : undefined;
  }
  return undefined;
}

function isValidTurnstileToken(token: unknown): token is string {
  return (
    typeof token === "string" &&
    token.length >= 1 &&
    token.length <= TURNSTILE_TOKEN_MAX_LENGTH &&
    token.trim().length > 0
  );
}

function logVerifyFailure(
  reason: string,
  details: { status?: number; errorCodes?: string[] } = {},
): void {
  console.warn(
    JSON.stringify({
      event: "turnstile_verify_failed",
      reason,
      ...details,
    }),
  );
}

type TurnstileVerifyResult =
  | { ok: true }
  | { ok: false; code: "verification_failed" | "verification_unavailable" };

export type TurnstileVerifier = (input: {
  token: string;
  clientKey: string;
  remoteIp?: string;
  config: ActiveBotVerificationConfig;
  expectedAction?: string;
}) => Promise<TurnstileVerifyResult>;

type FetchResponseLike = {
  status: number;
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
};

type FetchLike = (
  url: string,
  init: {
    method: string;
    body: BodyInit;
    signal: AbortSignal;
    headers: Record<string, string>;
  },
) => Promise<FetchResponseLike>;

async function readSiteverifyBody(
  response: FetchResponseLike,
): Promise<string | null> {
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_SITEVERIFY_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      reader.releaseLock();
    }
  }
  const rawText = await response.text();
  if (Buffer.byteLength(rawText, "utf8") > MAX_SITEVERIFY_BODY_BYTES) {
    return null;
  }
  return rawText;
}

export async function verifyTurnstileToken({
  token,
  clientKey,
  remoteIp,
  config,
  expectedAction = TURNSTILE_EXPECTED_ACTION,
  fetchFn = defaultFetch,
}: {
  token: string;
  clientKey: string;
  remoteIp?: string;
  config: ActiveBotVerificationConfig;
  expectedAction?: string;
  fetchFn?: FetchLike;
}): Promise<TurnstileVerifyResult> {
  if (!isValidTurnstileToken(token)) {
    return { ok: false, code: "verification_failed" };
  }

  const form = new URLSearchParams({
    secret: config.secretKey,
    response: token,
  });
  const effectiveRemoteIp = remoteIp ?? remoteIpForSiteverify(clientKey);
  if (effectiveRemoteIp) form.set("remoteip", effectiveRemoteIp);

  let rawText: string | null;
  try {
    const response = await fetchFn(config.siteverifyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(TURNSTILE_SITEVERIFY_TIMEOUT_MS),
    });
    if (response.status < 200 || response.status >= 300) {
      logVerifyFailure("http_status", { status: response.status });
      return { ok: false, code: "verification_unavailable" };
    }
    rawText = await readSiteverifyBody(response);
    if (rawText === null) {
      logVerifyFailure("body_too_large");
      return { ok: false, code: "verification_unavailable" };
    }
  } catch (cause) {
    logVerifyFailure(
      cause instanceof Error && cause.name === "TimeoutError"
        ? "timeout"
        : "network_error",
    );
    return { ok: false, code: "verification_unavailable" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch {
    logVerifyFailure("invalid_json");
    return { ok: false, code: "verification_unavailable" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    logVerifyFailure("unexpected_payload");
    return { ok: false, code: "verification_unavailable" };
  }
  const result = parsed as {
    success?: unknown;
    action?: unknown;
    hostname?: unknown;
    "error-codes"?: unknown;
  };
  const errorCodes = Array.isArray(result["error-codes"])
    ? result["error-codes"].filter(
        (code): code is string => typeof code === "string",
      )
    : undefined;
  if (result.success !== true) {
    logVerifyFailure("siteverify_rejected", {
      ...(errorCodes?.length ? { errorCodes } : {}),
    });
    return { ok: false, code: "verification_failed" };
  }
  if (result.action !== expectedAction) {
    logVerifyFailure("action_mismatch");
    return { ok: false, code: "verification_failed" };
  }
  if (
    typeof result.hostname !== "string" ||
    !config.expectedHostnames.has(result.hostname.trim().toLowerCase())
  ) {
    logVerifyFailure("hostname_mismatch");
    return { ok: false, code: "verification_failed" };
  }
  return { ok: true };
}

export type VerificationBurstThrottle = {
  tryConsume(
    clientKey: string,
    options: { nowMs?: number; limit: number },
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number };
};

export function createVerificationBurstThrottle(
  options: { windowMs?: number; maxKeys?: number } = {},
): VerificationBurstThrottle {
  const counter = createRollingWindowCounter({
    windowMs: options.windowMs ?? BURST_WINDOW_MS,
    maxKeys: options.maxKeys ?? MAX_BURST_KEYS,
  });
  return {
    tryConsume: (clientKey, opts) => counter.tryConsume(clientKey, opts),
  };
}

const globalForVerification = globalThis as typeof globalThis & {
  __klarantwortVerificationThrottle?: VerificationBurstThrottle;
};

function getDefaultVerificationBurstThrottle(): VerificationBurstThrottle {
  if (!globalForVerification.__klarantwortVerificationThrottle) {
    globalForVerification.__klarantwortVerificationThrottle =
      createVerificationBurstThrottle();
  }
  return globalForVerification.__klarantwortVerificationThrottle;
}

function verificationErrorResponse(
  code: BotVerificationErrorCode,
  options: { clearCookie?: boolean; secure?: boolean } = {},
): Response {
  const { body, status } = botVerificationErrorJson(code);
  const headers = new Headers();
  if (options.clearCookie) {
    headers.set(
      "set-cookie",
      buildClearVerificationCookieHeader(Boolean(options.secure)),
    );
  }
  return Response.json(body, { status, headers });
}

function verificationBurstResponse(retryAfterSeconds: number): Response {
  const { body, status } = readerRateLimitErrorJson("burst");
  return Response.json(body, {
    status,
    headers: { "Retry-After": String(retryAfterSeconds) },
  });
}

function logMisconfigured(missing: string[]): void {
  console.error(
    JSON.stringify({
      event: "bot_verification_misconfigured",
      missing,
    }),
  );
}

export type PageBotVerificationState =
  | { status: "not_required" }
  | { status: "unavailable" }
  | { status: "required"; siteKey: string; action: string }
  | { status: "verified"; siteKey: string; action: string };

export function evaluatePageBotVerification(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now(),
): PageBotVerificationState {
  const config = readBotVerificationConfig(env);
  if (config.status === "inactive" || config.status === "bypassed") {
    return { status: "not_required" };
  }
  if (config.status === "misconfigured") {
    logMisconfigured(config.missing);
    return { status: "unavailable" };
  }
  const rawCookie = parseCookieValue(
    headers.get("cookie"),
    READER_VERIFICATION_COOKIE,
  );
  const clientKey = extractClientKey(headers, env);
  if (verifyVerificationCookie(rawCookie, clientKey, config, nowMs)) {
    return {
      status: "verified",
      siteKey: config.siteKey,
      action: TURNSTILE_EXPECTED_ACTION,
    };
  }
  return {
    status: "required",
    siteKey: config.siteKey,
    action: TURNSTILE_EXPECTED_ACTION,
  };
}

export async function enforcePublicBotVerification(
  request: { url: string; headers: HeaderReader },
  {
    turnstileToken,
    allowCookie = true,
    env = process.env,
    nowMs = Date.now(),
    verifier = verifyTurnstileToken,
    burstThrottle = getDefaultVerificationBurstThrottle(),
  }: {
    turnstileToken?: string;
    allowCookie?: boolean;
    env?: Record<string, string | undefined>;
    nowMs?: number;
    verifier?: TurnstileVerifier;
    burstThrottle?: VerificationBurstThrottle;
  } = {},
): Promise<
  { ok: true; setCookie?: string } | { ok: false; response: Response }
> {
  const config = readBotVerificationConfig(env);
  if (config.status === "inactive" || config.status === "bypassed") {
    return { ok: true };
  }

  const secure = isSecureRequest(request.url, request.headers);
  const rawCookie = parseCookieValue(
    request.headers.get("cookie"),
    READER_VERIFICATION_COOKIE,
  );
  const hadCookie = rawCookie !== undefined;

  if (config.status === "misconfigured") {
    logMisconfigured(config.missing);
    return {
      ok: false,
      response: verificationErrorResponse("verification_unavailable", {
        clearCookie: hadCookie,
        secure,
      }),
    };
  }

  const clientKey = extractClientKey(request.headers, env);
  if (
    allowCookie &&
    verifyVerificationCookie(rawCookie, clientKey, config, nowMs)
  ) {
    return { ok: true };
  }

  if (turnstileToken === undefined) {
    return {
      ok: false,
      response: verificationErrorResponse("verification_required", {
        clearCookie: hadCookie,
        secure,
      }),
    };
  }

  const burst = burstThrottle.tryConsume(clientKey, {
    nowMs,
    limit: readPublicClientLimits(env).burstLimitPerMinute,
  });
  if (!burst.allowed) {
    return {
      ok: false,
      response: verificationBurstResponse(burst.retryAfterSeconds),
    };
  }

  if (!isValidTurnstileToken(turnstileToken)) {
    return {
      ok: false,
      response: verificationErrorResponse("verification_failed", {
        clearCookie: hadCookie,
        secure,
      }),
    };
  }

  const result = await verifier({
    token: turnstileToken,
    clientKey,
    remoteIp: extractClientIp(request.headers, env),
    config,
  });
  if (!result.ok) {
    return {
      ok: false,
      response: verificationErrorResponse(result.code, {
        clearCookie: hadCookie,
        secure,
      }),
    };
  }

  const signed = signVerificationCookie(clientKey, config, nowMs);
  return {
    ok: true,
    setCookie: buildVerificationCookieHeader(signed, config.ttlSeconds, secure),
  };
}
