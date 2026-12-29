import { headers } from "next/headers";
import { sharedDatabase } from "../../../src/db";
import { getPersonalDailyQuota } from "../../../src/reader/access";
import { DailyQuotaSync } from "../_components/daily-quota-counter";

// Emits a live quota counter sync after lazy spending settles on streamed
// /ask boundaries (answers, abstentions, errors, late summaries) in both
// public and invite modes. Skips the lookup when a spend guard confirms no
// daily slot was consumed on this request.
export async function QuotaSync({
  shouldSync,
}: {
  shouldSync?: () => boolean;
} = {}) {
  if (shouldSync && !shouldSync()) return null;
  const quota = await getPersonalDailyQuota(await headers(), {
    prisma: sharedDatabase,
  });
  return quota ? <DailyQuotaSync quota={quota} /> : null;
}
