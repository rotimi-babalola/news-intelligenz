import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { SearchProvider } from "../../search";

// Count reserved calls, including failed requests that may have spent allowance.
export async function countProviderCallsSince(
  prisma: PrismaClient | Prisma.TransactionClient,
  provider: SearchProvider,
  since: Date,
) {
  return prisma.searchProviderCall.count({
    where: {
      startedAt: { gte: since },
      provider,
    },
  });
}
