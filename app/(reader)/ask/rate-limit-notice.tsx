import Link from "next/link";
import { messages as catalog, type Locale } from "../../../src/i18n";
import {
  isRetryableRateLimitReason,
  type ReaderRateLimitReason,
} from "../../../src/reader/access-policy";
import { DailyQuotaSync } from "../_components/daily-quota-counter";
import { AskFocus } from "./ask-focus";
import styles from "./ask.module.css";

export function RateLimitNotice({
  language,
  reason,
  retryHref,
  limitForZero,
}: {
  language: Locale;
  reason: ReaderRateLimitReason;
  retryHref: string;
  limitForZero?: number;
}) {
  const retryable = isRetryableRateLimitReason(reason);
  return (
    <>
      {reason === "personal_daily" && limitForZero !== undefined ? (
        <DailyQuotaSync quota={{ remaining: 0, limit: limitForZero }} />
      ) : null}
      <p id="ask-notice" tabIndex={-1} role="status" className={styles.notice}>
        {catalog[language].quota.rateLimits[reason]}
        {retryable ? (
          <>
            {" "}
            <Link className={styles.noticeRetry} href={retryHref}>
              {catalog[language].ask.retry}
            </Link>
          </>
        ) : null}
      </p>
      <AskFocus targetId="ask-notice" />
    </>
  );
}
