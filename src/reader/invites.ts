import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { isValidInviteTokenFormat, positiveEnvInt } from "./access-policy";

const DEFAULT_DAILY_LIMIT = 30;
const MAX_LIMIT = 10_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function utcDayString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function defaultDailyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveEnvInt(env.READER_DEFAULT_DAILY_LIMIT, DEFAULT_DAILY_LIMIT);
}

export async function issueReaderInvite(
  prisma: PrismaClient,
  label: string,
  options: { dailyLimit?: number } = {},
) {
  const trimmed = label.trim();
  if (!trimmed || trimmed.length > 100) {
    throw new Error("Label must contain 1–100 characters");
  }
  const { dailyLimit } = options;
  if (
    dailyLimit !== undefined &&
    (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > MAX_LIMIT)
  ) {
    throw new Error(
      `Daily limit must be an integer between 1 and ${MAX_LIMIT}`,
    );
  }

  const token = randomBytes(32).toString("base64url");
  const record = await prisma.readerInvite.create({
    data: {
      label: trimmed,
      verifier: hashInviteToken(token),
      dailyLimit: dailyLimit ?? null,
    },
  });

  return {
    id: record.id,
    label: record.label,
    token,
    dailyLimit: record.dailyLimit,
    effectiveDailyLimit: record.dailyLimit ?? defaultDailyLimit(),
  };
}

export async function listReaderInvites(
  prisma: PrismaClient,
  now = new Date(),
) {
  const today = utcDayString(now);
  const fallbackLimit = defaultDailyLimit();
  const rows = await prisma.readerInvite.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      label: true,
      dailyLimit: true,
      createdAt: true,
      revokedAt: true,
      lastUsedAt: true,
      usageDay: true,
      questionsToday: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    status: row.revokedAt ? ("revoked" as const) : ("active" as const),
    dailyLimit: row.dailyLimit,
    effectiveDailyLimit: row.dailyLimit ?? fallbackLimit,
    questionsToday: row.usageDay === today ? row.questionsToday : 0,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
  }));
}

export async function revokeReaderInvite(
  prisma: PrismaClient,
  id: string,
): Promise<boolean> {
  if (!UUID_PATTERN.test(id)) return false;
  const result = await prisma.readerInvite.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count === 1;
}

export async function verifyReaderInviteCode(
  prisma: PrismaClient,
  rawCode: string | null | undefined,
): Promise<
  | { valid: true; id: string; token: string; dailyLimit: number | null }
  | { valid: false }
> {
  const trimmed = rawCode?.trim() ?? "";
  if (!isValidInviteTokenFormat(trimmed)) return { valid: false };
  const record = await prisma.readerInvite.findUnique({
    where: { verifier: hashInviteToken(trimmed) },
    select: { id: true, revokedAt: true, dailyLimit: true },
  });
  if (!record || record.revokedAt) return { valid: false };
  return {
    valid: true,
    id: record.id,
    token: trimmed,
    dailyLimit: record.dailyLimit,
  };
}
