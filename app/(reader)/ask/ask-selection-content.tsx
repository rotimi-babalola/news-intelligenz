import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  format,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import { toDossierView } from "../../../src/reader/dossier";
import { groupedAnswer } from "../../../src/reader/grouped";
import {
  resolveScopeToggle,
  type AskSelection,
} from "../../../src/reader/selection";
import {
  decorateDossierView,
  type AskReadingMode,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import type { ReaderRateLimitReason } from "../../../src/reader/access-policy";
import type { ReaderSpendGuard } from "../../../src/reader/spend-guard";
import { AnswerPending } from "./answer-pending";
import { AnswerSection } from "./answer-section";
import { AnswerView } from "./answer-view";
import styles from "./ask.module.css";
import { DossierSection } from "./dossier-section";
import { FollowUp } from "./follow-up";
import { ModeSwitcher } from "./mode-switcher";
import {
  ProceedingsSummaryPending,
  ProceedingsSummaryStream,
} from "./proceedings-summary";
import { QuestionContextSummary, type ScopeLink } from "./question-block";
import { QuotaSync } from "./quota-sync";
import { RateLimitNotice } from "./rate-limit-notice";
import { SimpleAnswerPending, SimpleAnswerView } from "./simple-answer";

type AskPageSelection =
  | AskSelection
  | { kind: "rate_limited"; reason: ReaderRateLimitReason }
  | { kind: "unauthorized" };

type QuestionContextProps = {
  selectionPromise: Promise<AskPageSelection>;
  language: Locale;
  messages: AskMessages;
  all: boolean;
  pinnedCount: number;
  showAllHref: string;
  showDefaultHref: string;
};

export async function QuestionContext({
  selectionPromise,
  language,
  messages,
  all,
  pinnedCount,
  showAllHref,
  showDefaultHref,
}: QuestionContextProps) {
  const selection = await selectionPromise;
  if (selection.kind === "rate_limited" || selection.kind === "unauthorized") {
    return null;
  }
  if (selection.kind === "error" || selection.dossiers.length === 0) {
    return <p className={styles.contextLine}>{messages.answerLanguage}</p>;
  }
  const shown = selection.dossiers.length;
  const toggle = resolveScopeToggle({
    all,
    pinnedCount,
    shown,
    matched: selection.matched,
  });
  let scopeLink: ScopeLink | undefined;
  if (toggle?.kind === "show_all") {
    scopeLink = {
      href: showAllHref,
      label: format(messages.showAll, { count: toggle.count }),
    };
  } else if (toggle?.kind === "show_selected") {
    scopeLink = {
      href: showDefaultHref,
      label: plural(language, toggle.count, messages.showSelected),
    };
  } else if (toggle?.kind === "show_top") {
    scopeLink = {
      href: showDefaultHref,
      label: plural(language, toggle.count, messages.showTop),
    };
  }

  return (
    <QuestionContextSummary
      language={language}
      messages={messages}
      matched={selection.matched}
      shown={shown}
      scopeLink={scopeLink}
    />
  );
}

type AskSelectionContentProps = {
  selectionPromise: Promise<AskPageSelection>;
  question: string;
  language: Locale;
  ids: string[];
  all: boolean;
  mode: AskReadingMode;
  retrying: boolean;
  messages: AskMessages;
  retryHref: string;
  copyHref: string;
  unpinnedHref: string;
  simpleHref: string;
  detailedHref: string;
  beforeSpend?: ReaderSpendGuard;
  accessRedirectHref: string;
  shouldSyncQuota?: () => boolean;
  quotaLimit?: number;
};

export async function AskSelectionContent({
  selectionPromise,
  question,
  language,
  ids,
  all,
  mode,
  retrying,
  messages,
  retryHref,
  copyHref,
  unpinnedHref,
  simpleHref,
  detailedHref,
  beforeSpend,
  accessRedirectHref,
  shouldSyncQuota,
  quotaLimit,
}: AskSelectionContentProps) {
  const selection = await selectionPromise;

  if (selection.kind === "unauthorized") {
    redirect(accessRedirectHref);
  }

  if (selection.kind === "rate_limited") {
    return (
      <RateLimitNotice
        language={language}
        reason={selection.reason}
        retryHref={copyHref}
        limitForZero={quotaLimit}
      />
    );
  }

  if (selection.kind === "error") {
    const copy = {
      no_match: messages.noMatch,
      proceeding_missing: messages.proceedingMissing,
      proceeding_not_found: messages.proceedingNotFound,
      search_failed: messages.searchFailed,
    }[selection.code];
    const noticeRetryHref =
      selection.code === "proceeding_not_found" ? unpinnedHref : copyHref;

    return (
      <>
        <QuotaSync shouldSync={shouldSyncQuota} />
        <p className={styles.notice}>
          {copy}{" "}
          <Link className={styles.noticeRetry} href={noticeRetryHref}>
            {messages.retry}
          </Link>
        </p>
        <FollowUp
          key={`${language}:${question}`}
          language={language}
          messages={messages}
        />
      </>
    );
  }

  const sourceContext: SourceLinkContext = {
    language,
    question,
    ...(ids.length > 0 ? { proceedingApiIds: ids } : {}),
    ...(all ? { all: true } : {}),
    ...(mode === "detailed" ? { mode: "detailed" } : {}),
  };
  const shown = selection.dossiers.length;
  const pinnedIds = selection.dossiers.map((item) => item.apiId);
  const followUp = (
    <FollowUp
      key={`${language}:${question}:${pinnedIds.join(",")}`}
      language={language}
      messages={messages}
      pinnedProceedingIds={pinnedIds}
      sourceContext={sourceContext}
    />
  );

  if (!shown) {
    const emptyAnswer = groupedAnswer(language, [], 0);
    return (
      <>
        <QuotaSync shouldSync={shouldSyncQuota} />
        {mode === "simple" ? (
          <SimpleAnswerView answer={emptyAnswer} messages={messages} />
        ) : (
          <AnswerView answer={emptyAnswer} messages={messages} />
        )}
        {followUp}
      </>
    );
  }

  const modeSwitcher = (
    <ModeSwitcher
      mode={mode}
      simpleHref={simpleHref}
      detailedHref={detailedHref}
      messages={messages}
    />
  );

  if (mode === "simple") {
    return (
      <>
        {modeSwitcher}
        <Suspense
          fallback={
            <SimpleAnswerPending messages={messages} retrying={retrying} />
          }
        >
          <AnswerSection
            question={question}
            language={language}
            dossiers={selection.dossiers}
            matched={selection.matched}
            messages={messages}
            retryHref={retryHref}
            rateLimitRetryHref={copyHref}
            sourceContext={sourceContext}
            mode="simple"
            detailedHref={detailedHref}
            beforeSpend={beforeSpend}
            accessRedirectHref={accessRedirectHref}
            shouldSyncQuota={shouldSyncQuota}
            quotaLimit={quotaLimit}
          />
        </Suspense>
        {followUp}
      </>
    );
  }

  const dossiers = selection.dossiers.map((dossier) =>
    decorateDossierView(toDossierView(dossier, language), sourceContext),
  );
  const summaryKey = `${language}:${question}:${all ? "1" : "0"}:${pinnedIds.join(",")}`;

  return (
    <>
      {modeSwitcher}
      <DossierSection
        items={dossiers}
        summary={
          <Suspense
            key={`summary:${summaryKey}`}
            fallback={
              <ProceedingsSummaryPending
                count={shown}
                language={language}
                messages={messages}
              />
            }
          >
            <ProceedingsSummaryStream
              question={question}
              language={language}
              dossiers={selection.dossiers}
              messages={messages}
              sourceContext={sourceContext}
              beforeSpend={beforeSpend}
              shouldSyncQuota={shouldSyncQuota}
            />
          </Suspense>
        }
        language={language}
        messages={messages}
      />
      <Suspense
        fallback={<AnswerPending messages={messages} retrying={retrying} />}
      >
        <AnswerSection
          question={question}
          language={language}
          dossiers={selection.dossiers}
          matched={selection.matched}
          messages={messages}
          retryHref={retryHref}
          rateLimitRetryHref={copyHref}
          sourceContext={sourceContext}
          mode="detailed"
          beforeSpend={beforeSpend}
          accessRedirectHref={accessRedirectHref}
          shouldSyncQuota={shouldSyncQuota}
          quotaLimit={quotaLimit}
        />
      </Suspense>
      {followUp}
    </>
  );
}
