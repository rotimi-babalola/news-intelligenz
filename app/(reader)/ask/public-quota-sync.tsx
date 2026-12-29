import { headers } from "next/headers";
import { getPersonalDailyQuota } from "../../../src/reader/access";
import { readAccessMode } from "../../../src/reader/access-policy";
import { DailyQuotaSync } from "../_components/daily-quota-counter";

// Emits a live quota counter sync after lazy public-mode spending settles on
// streamed /ask boundaries (answers, abstentions, errors, late summaries).
export async function PublicQuotaSync() {
  if (readAccessMode() !== "public") return null;
  const quota = await getPersonalDailyQuota(await headers());
  return quota ? <DailyQuotaSync quota={quota} /> : null;
}
