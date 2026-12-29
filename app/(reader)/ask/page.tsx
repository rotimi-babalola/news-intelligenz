import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { sharedDatabase } from "../../../src/db";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import {
  format,
  isLocale,
  messages as catalog,
  type Locale,
} from "../../../src/i18n";
import {
  checkReaderPageAccess,
  getPersonalDailyQuota,
} from "../../../src/reader/access";
import {
  buildAccessRedirectPath,
  readAccessMode,
  type ReaderRateLimitReason,
} from "../../../src/reader/access-policy";
import { selectForAnswer } from "../../../src/reader/ask";
import { evaluatePageBotVerification } from "../../../src/reader/bot-verification";
import { inferLanguage } from "../../../src/reader/language";
import { mayGenerateAnswer } from "../../../src/reader/request-gate";
import {
  parseProceedingApiIds,
  type AskSelection,
} from "../../../src/reader/selection";
import {
  buildAskHref,
  parseAskReadingMode,
  type AskReadingMode,
} from "../../../src/reader/source-context";
import {
  ReaderSpendRefusedError,
  type ReaderSpendGuard,
} from "../../../src/reader/spend-guard";
import { AskFocus } from "./ask-focus";
import { AskLoadingSkeleton } from "./ask-skeleton";
import { AskSelectionContent, QuestionContext } from "./ask-selection-content";
import { AskView } from "./ask-view";
import styles from "./ask.module.css";
import { FollowUp } from "./follow-up";
import { QuestionBlock, QuestionContextLoading } from "./question-block";
import { RateLimitNotice } from "./rate-limit-notice";
import { AskVerificationInterstitial } from "./verification-interstitial";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

// A cold link must render the same answer as the in-page flow, so it reads the
// record and generates the brief on every request.
export const dynamic = "force-dynamic";

function single(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

type AskPageSelection =
  | AskSelection
  | { kind: "rate_limited"; reason: ReaderRateLimitReason }
  | { kind: "unauthorized" };

async function resolveSelection({
  question,
  language,
  ids,
  all,
  beforeSpend,
}: {
  question: string;
  language: Locale;
  ids: string[];
  all: boolean;
  beforeSpend?: ReaderSpendGuard;
}): Promise<AskPageSelection> {
  try {
    const prisma = sharedDatabase();
    return await selectForAnswer(prisma, {
      question,
      language,
      proceedingApiIds: ids,
      all,
      beforeSpend,
    });
  } catch (cause) {
    if (cause instanceof ReaderSpendRefusedError) {
      return cause.decision.status === "unauthorized"
        ? { kind: "unauthorized" }
        : { kind: "rate_limited", reason: cause.decision.reason };
    }
    console.error("Ask selection failed", cause);
    return {
      kind: "error",
      code: "search_failed",
      message: "The question search is unavailable right now. Try again.",
    };
  }
}

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    p?: string | string[];
    l?: string | string[];
    r?: string | string[];
    a?: string | string[];
    m?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const question = single(params.q)?.trim() ?? "";
  const requested = single(params.l);
  const language: Locale = isLocale(requested)
    ? requested
    : inferLanguage(question);
  const messages = catalog[language].ask;
  const questionLanguage = inferLanguage(question);
  const all = single(params.a) === "1";
  const mode = parseAskReadingMode(params.m);
  // Pins survive "show all": the page shows the union of pinned and matched
  // records, so the count and the sections always describe the same set.
  const ids = parseProceedingApiIds(params.p);
  const retrying = single(params.r) === "1";

  const href = (
    next: Locale,
    retry = false,
    pins = ids,
    everything = all,
    nextMode: AskReadingMode = mode,
  ) =>
    buildAskHref({
      question,
      language: next,
      mode: nextMode,
      retry,
      all: everything,
      proceedingApiIds: pins,
    });
  const languageHrefs = { en: href("en"), de: href("de") };
  const retryHref = href(language, true);
  const copyHref = href(language);
  const simpleHref = href(language, false, ids, all, "simple");
  const detailedHref = href(language, false, ids, all, "detailed");
  // A stale pin cannot survive the same URL, so retry its question unpinned.
  const unpinnedHref = href(language, false, []);

  const requestHeaders = await headers();
  const willSpend =
    Boolean(question) &&
    question.length <= MAX_BRIEF_QUESTION_LENGTH &&
    mayGenerateAnswer(requestHeaders);

  if (readAccessMode() === "disabled") {
    return (
      <AskView
        language={language}
        messages={messages}
        languageHrefs={question ? languageHrefs : undefined}
      >
        <p
          id="ask-notice"
          tabIndex={-1}
          role="status"
          className={styles.notice}
        >
          {messages.servicePaused}
        </p>
        <AskFocus targetId="ask-notice" />
      </AskView>
    );
  }

  if (willSpend) {
    const bot = evaluatePageBotVerification(requestHeaders);
    if (bot.status === "unavailable") {
      return (
        <AskView
          language={language}
          messages={messages}
          languageHrefs={languageHrefs}
        >
          <QuestionBlock
            question={question}
            questionLanguage={questionLanguage}
            language={language}
            messages={messages}
            copyHref={copyHref}
          />
          <p
            id="ask-notice"
            tabIndex={-1}
            role="status"
            className={styles.notice}
          >
            {catalog[language].verification.errors.verification_unavailable}
          </p>
          <AskFocus targetId="ask-notice" />
        </AskView>
      );
    }
    if (bot.status === "required") {
      return (
        <AskView
          language={language}
          messages={messages}
          languageHrefs={languageHrefs}
        >
          <AskVerificationInterstitial
            question={question}
            questionLanguage={questionLanguage}
            language={language}
            askMessages={messages}
            verificationMessages={catalog[language].verification}
            copyHref={copyHref}
            siteKey={bot.siteKey}
            action={bot.action}
          />
        </AskView>
      );
    }
  }

  const accessRedirectHref = buildAccessRedirectPath(
    "/ask",
    question ? href(language).slice("/ask".length) : "",
  );
  const access = await checkReaderPageAccess(requestHeaders, {
    consume: willSpend ? "question" : "none",
    lazySpend: willSpend,
    prismaProvider: sharedDatabase,
  });
  const spendGuard =
    access.status === "allowed" ? access.spendGuard?.claim : undefined;
  const didSpend =
    access.status === "allowed" ? access.spendGuard?.didSpend : undefined;
  if (access.status === "allowed" && access.release) {
    const release = access.release;
    after(() => release());
  }
  if (access.status === "unauthorized") {
    redirect(accessRedirectHref);
  }
  if (access.status === "service_paused") {
    return (
      <AskView
        language={language}
        messages={messages}
        languageHrefs={question ? languageHrefs : undefined}
      >
        <p
          id="ask-notice"
          tabIndex={-1}
          role="status"
          className={styles.notice}
        >
          {messages.servicePaused}
        </p>
        <AskFocus targetId="ask-notice" />
      </AskView>
    );
  }
  if (access.status === "rate_limited") {
    const quota = await getPersonalDailyQuota(requestHeaders, {
      prisma: sharedDatabase,
    });
    return (
      <AskView
        language={language}
        messages={messages}
        languageHrefs={languageHrefs}
        quota={quota}
        quotaRemainingMessages={catalog[language].quota.remaining}
      >
        <QuestionBlock
          question={question}
          questionLanguage={questionLanguage}
          language={language}
          messages={messages}
          matched={0}
          shown={0}
          copyHref={copyHref}
          disclaimer={catalog[language].disclaimer.summary}
        />
        <RateLimitNotice
          language={language}
          reason={access.reason}
          retryHref={copyHref}
        />
      </AskView>
    );
  }

  const quota = await getPersonalDailyQuota(requestHeaders, {
    prisma: sharedDatabase,
  });

  if (!question) {
    return (
      <AskView
        language={language}
        messages={messages}
        quota={quota}
        quotaRemainingMessages={catalog[language].quota.remaining}
      >
        <p id="ask-notice" tabIndex={-1} className={styles.notice}>
          {messages.missing}
        </p>
        <AskFocus targetId="ask-notice" />
        <FollowUp
          key={`${language}:${question}`}
          language={language}
          messages={messages}
        />
      </AskView>
    );
  }

  // A subresource load (an <img> or <iframe> on another page) must not spend
  // model calls; a document navigation, a client route fetch or curl may.
  if (!mayGenerateAnswer(requestHeaders)) {
    notFound();
  }

  if (question.length > MAX_BRIEF_QUESTION_LENGTH) {
    return (
      <AskView
        language={language}
        messages={messages}
        languageHrefs={languageHrefs}
        quota={quota}
        quotaRemainingMessages={catalog[language].quota.remaining}
      >
        <QuestionBlock
          question={question}
          questionLanguage={questionLanguage}
          language={language}
          messages={messages}
          matched={0}
          shown={0}
          copyHref={copyHref}
          disclaimer={catalog[language].disclaimer.summary}
        />
        <p className={styles.notice}>
          {format(messages.questionTooLong, { max: MAX_BRIEF_QUESTION_LENGTH })}
        </p>
        <FollowUp
          key={`${language}:${question}`}
          language={language}
          messages={messages}
        />
      </AskView>
    );
  }

  // Start proceeding selection once and stream both the metadata count and page
  // body behind keyed Suspense boundaries so language switches and "Show all"
  // transitions show the skeleton immediately instead of freezing the old view.
  const selectionKey = `${language}:${question}:${all ? "1" : "0"}:${ids.join(",")}`;
  const selectionPromise = resolveSelection({
    question,
    language,
    ids,
    all,
    beforeSpend: spendGuard,
  });

  return (
    <AskView
      language={language}
      messages={messages}
      languageHrefs={languageHrefs}
      skipHref="#answer-section"
      quota={quota}
      quotaRemainingMessages={catalog[language].quota.remaining}
    >
      <QuestionBlock
        question={question}
        questionLanguage={questionLanguage}
        language={language}
        messages={messages}
        copyHref={copyHref}
        disclaimer={catalog[language].disclaimer.summary}
        contextLine={
          <Suspense
            key={`ctx:${selectionKey}`}
            fallback={<QuestionContextLoading messages={messages} />}
          >
            <QuestionContext
              selectionPromise={selectionPromise}
              language={language}
              messages={messages}
              all={all}
              pinnedCount={ids.length}
              showAllHref={href(language, false, ids, true)}
              showDefaultHref={href(language, false, ids, false)}
            />
          </Suspense>
        }
      />
      <Suspense
        key={`body:${selectionKey}:${mode}`}
        fallback={<AskLoadingSkeleton messages={messages} mode={mode} />}
      >
        <AskSelectionContent
          selectionPromise={selectionPromise}
          question={question}
          language={language}
          ids={ids}
          all={all}
          mode={mode}
          retrying={retrying}
          messages={messages}
          retryHref={retryHref}
          copyHref={copyHref}
          unpinnedHref={unpinnedHref}
          simpleHref={simpleHref}
          detailedHref={detailedHref}
          beforeSpend={spendGuard}
          accessRedirectHref={accessRedirectHref}
          shouldSyncQuota={didSpend}
          quotaLimit={quota?.limit}
        />
      </Suspense>
    </AskView>
  );
}
