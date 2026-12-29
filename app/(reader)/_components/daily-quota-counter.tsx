"use client";

import { useEffect, useState } from "react";
import {
  formatDailyQuota,
  type CountMessages,
  type Locale,
} from "../../../src/i18n";
import type { PersonalDailyQuota } from "../../../src/reader/access";

const QUOTA_UPDATED_EVENT = "klarantwort:quota-updated";

type QuotaUpdateDetail = PersonalDailyQuota | { remaining: number };

export function dispatchQuotaUpdate(update: QuotaUpdateDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<QuotaUpdateDetail>(QUOTA_UPDATED_EVENT, { detail: update }),
  );
}

export function DailyQuotaCounter({
  initialQuota,
  language,
  remainingMessages,
  className,
}: {
  initialQuota: PersonalDailyQuota | null;
  language: Locale;
  remainingMessages: CountMessages;
  className?: string;
}) {
  // Ephemeral client mirror so in-page actions (follow-ups, personal_daily 429)
  // update the SSR-rendered personal counter without reloading the page.
  const [quota, setQuota] = useState<PersonalDailyQuota | null>(initialQuota);

  useEffect(() => {
    setQuota(initialQuota);
  }, [initialQuota?.remaining, initialQuota?.limit]);

  useEffect(() => {
    const handleUpdate = (event: Event) => {
      const detail = (event as CustomEvent<QuotaUpdateDetail>).detail;
      if (!detail || typeof detail.remaining !== "number") return;
      setQuota((current) => {
        if ("limit" in detail && typeof detail.limit === "number") {
          return {
            remaining: Math.max(0, detail.remaining),
            limit: detail.limit,
          };
        }
        if (!current) return current;
        return {
          remaining: Math.max(0, detail.remaining),
          limit: current.limit,
        };
      });
    };
    window.addEventListener(QUOTA_UPDATED_EVENT, handleUpdate);
    return () => window.removeEventListener(QUOTA_UPDATED_EVENT, handleUpdate);
  }, []);

  if (!quota) return null;

  return (
    <p
      className={className}
      role="status"
      aria-live="polite"
      data-testid="daily-quota"
    >
      {formatDailyQuota(language, quota, { remaining: remainingMessages })}
    </p>
  );
}

export function DailyQuotaSync({ quota }: { quota: PersonalDailyQuota }) {
  useEffect(() => {
    dispatchQuotaUpdate(quota);
  }, [quota.remaining, quota.limit]);
  return null;
}
