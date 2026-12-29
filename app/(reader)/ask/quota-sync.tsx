import { headers } from "next/headers";
import { sharedDatabase } from "../../../src/db";
import { getPersonalDailyQuota } from "../../../src/reader/access";
import {
  readAccessMode,
  requiresReaderInvite,
} from "../../../src/reader/access-policy";
import { DailyQuotaSync } from "../_components/daily-quota-counter";

// Emits a live quota counter sync after lazy spending settles on streamed
// /ask boundaries (answers, abstentions, errors, late summaries) in both
// public and invite modes.
export async function QuotaSync() {
  const mode = readAccessMode();
  if (mode === "disabled") return null;
  const requestHeaders = await headers();
  if (mode !== "public" && !requiresReaderInvite(requestHeaders, mode)) {
    return null;
  }
  const quota = await getPersonalDailyQuota(requestHeaders, {
    ...(mode !== "public" ? { prisma: sharedDatabase() } : {}),
  });
  return quota ? <DailyQuotaSync quota={quota} /> : null;
}
