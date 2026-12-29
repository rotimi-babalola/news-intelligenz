import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { sharedDatabase } from "../../../src/db";
import type { AskMessages, Locale } from "../../../src/i18n";
import type { Dossier } from "../../../src/dip/explain/types";
import { answerProceedings } from "../../../src/reader/ask";
import {
  decorateGroupedAnswer,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import {
  ReaderSpendRefusedError,
  type ReaderSpendGuard,
} from "../../../src/reader/spend-guard";
import { AnswerFailed } from "./answer-failed";
import { AnswerView } from "./answer-view";
import { QuotaSync } from "./quota-sync";
import { RateLimitNotice } from "./rate-limit-notice";
import { SimpleAnswerFailed, SimpleAnswerView } from "./simple-answer";

type AnswerSectionBaseProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  matched: number;
  messages: AskMessages;
  retryHref: string;
  rateLimitRetryHref: string;
  sourceContext?: SourceLinkContext;
  beforeSpend?: ReaderSpendGuard;
  accessRedirectHref: string;
  shouldSyncQuota?: () => boolean;
  quotaLimit?: number;
};

type AnswerSectionProps = AnswerSectionBaseProps &
  ({ mode: "simple"; detailedHref: string } | { mode?: "detailed" });

// The slow half of the page. It runs inside Suspense so the record (or mode
// switcher) has already flushed to the reader while briefs generate. Shares the
// process-scoped pool with Section 01's streamed summary boundary.
export async function AnswerSection(
  props: AnswerSectionProps,
): Promise<ReactNode> {
  const {
    question,
    language,
    dossiers,
    matched,
    messages,
    retryHref,
    rateLimitRetryHref,
    sourceContext,
    beforeSpend,
    accessRedirectHref,
    shouldSyncQuota,
    quotaLimit,
  } = props;
  const summaryMode = props.mode === "simple" ? "simple" : "detailed";

  try {
    const prisma = sharedDatabase();
    const answer = await answerProceedings(prisma, {
      question,
      language,
      dossiers,
      matched,
      summaryMode,
      beforeSpend,
    });
    const decorated = decorateGroupedAnswer(answer, sourceContext);
    if (props.mode === "simple") {
      return (
        <>
          <QuotaSync shouldSync={shouldSyncQuota} />
          <SimpleAnswerView
            answer={decorated}
            messages={messages}
            detailedHref={props.detailedHref}
            retryHref={retryHref}
          />
        </>
      );
    }
    return (
      <>
        <QuotaSync shouldSync={shouldSyncQuota} />
        <AnswerView
          answer={decorated}
          messages={messages}
          retryHref={retryHref}
        />
      </>
    );
  } catch (cause) {
    if (cause instanceof ReaderSpendRefusedError) {
      if (cause.decision.status === "unauthorized") {
        redirect(accessRedirectHref);
      }
      return (
        <RateLimitNotice
          language={language}
          reason={cause.decision.reason}
          retryHref={rateLimitRetryHref}
          limitForZero={quotaLimit}
        />
      );
    }
    console.error("Answer generation failed", cause);
    if (props.mode === "simple") {
      return (
        <>
          <QuotaSync shouldSync={shouldSyncQuota} />
          <SimpleAnswerFailed
            messages={messages}
            retryHref={retryHref}
            detailedHref={props.detailedHref}
          />
        </>
      );
    }
    return (
      <>
        <QuotaSync shouldSync={shouldSyncQuota} />
        <AnswerFailed messages={messages} retryHref={retryHref} />
      </>
    );
  }
}
