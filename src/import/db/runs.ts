import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import type { Feed } from "../../sources";
import { createRun, findRun } from "../../run.repository";

export async function recordFeedFailure(
  prisma: PrismaClient,
  runId: string,
  feed: Feed,
  message: string,
) {
  const inputHash = createHash("sha256")
    .update(`fetch-failure:${feed.id}:${feed.url}`)
    .digest("hex");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(8135421)`;
    const previous = await findRun(tx, runId);
    if (previous) return previous;
    return createRun(tx, {
      id: runId,
      feedId: feed.id,
      sourceKind: "news_feed",
      inputHash,
      status: "failed",
      completedAt: new Date(),
      validCount: 0,
      invalidCount: 0,
      error: message,
    });
  });
}
