import { createHash, randomBytes } from "node:crypto";
import { database } from "../db";
import type { PrismaClient } from "../generated/prisma/client";
import {
  isValidInviteTokenFormat,
  parseCookieValue,
  READER_INVITE_COOKIE,
  readAccessMode,
  requiresReaderInvite,
  type HeaderReader,
  type ReaderAccessMode,
} from "./access-policy";

const DEFAULT_DAILY_LIMIT = 30;
const MAX_DAILY_LIMIT = 10_000;

function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function utcDayString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function defaultDailyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  const parsed = Number.parseInt(env.READER_DEFAULT_DAILY_LIMIT ?? "", 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_DAILY_LIMIT) {
    return parsed;
  }
  return DEFAULT_DAILY_LIMIT;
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
    (!Number.isInteger(dailyLimit) ||
      dailyLimit < 1 ||
      dailyLimit > MAX_DAILY_LIMIT)
  ) {
    throw new Error(
      `Daily limit must be an integer between 1 and ${MAX_DAILY_LIMIT}`,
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
  const result = await prisma.readerInvite.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count === 1;
}

export async function verifyReaderInviteCode(
  prisma: PrismaClient,
  rawCode: string | null | undefined,
): Promise<{ valid: true; id: string; token: string } | { valid: false }> {
  const trimmed = rawCode?.trim() ?? "";
  if (!isValidInviteTokenFormat(trimmed)) return { valid: false };
  const record = await prisma.readerInvite.findUnique({
    where: { verifier: hashInviteToken(trimmed) },
    select: { id: true, revokedAt: true },
  });
  if (!record || record.revokedAt) return { valid: false };
  return { valid: true, id: record.id, token: trimmed };
}

type ReaderSessionResult =
  { status: "allowed"; inviteId: string | null } | { status: "unauthorized" };

export async function authorizeReaderSession(
  prisma: PrismaClient,
  headers: HeaderReader,
  {
    mode = readAccessMode(),
    now = new Date(),
  }: {
    mode?: ReaderAccessMode;
    now?: Date;
  } = {},
): Promise<ReaderSessionResult> {
  if (!requiresReaderInvite(headers, mode)) {
    return { status: "allowed", inviteId: null };
  }
  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  const verified = await verifyReaderInviteCode(prisma, token);
  if (!verified.valid) return { status: "unauthorized" };

  await prisma.readerInvite.updateMany({
    where: { id: verified.id, revokedAt: null },
    data: { lastUsedAt: now },
  });
  return { status: "allowed", inviteId: verified.id };
}

// Server-page helper that short-circuits on localhost without opening a pool
// and validates active invite sessions against PostgreSQL when invite mode is on.
export async function checkReaderPageAccess(
  headers: HeaderReader,
): Promise<ReaderSessionResult> {
  const mode = readAccessMode();
  if (!requiresReaderInvite(headers, mode)) {
    return { status: "allowed", inviteId: null };
  }
  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  if (!isValidInviteTokenFormat(token)) {
    return { status: "unauthorized" };
  }
  const prisma = database();
  try {
    return await authorizeReaderSession(prisma, headers, { mode });
  } finally {
    await prisma.$disconnect();
  }
}

// Checks whether the request already holds an active invite cookie without
// opening a database connection when no cookie is present (e.g. health checks).
export async function hasActiveReaderSession(
  headers: HeaderReader,
): Promise<boolean> {
  const token = parseCookieValue(headers.get("cookie"), READER_INVITE_COOKIE);
  if (!isValidInviteTokenFormat(token)) return false;
  const prisma = database();
  try {
    const verified = await verifyReaderInviteCode(prisma, token);
    return verified.valid;
  } catch {
    return false;
  } finally {
    await prisma.$disconnect();
  }
}
