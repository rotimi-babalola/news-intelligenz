import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { database } from "../../../src/db";
import { MAX_BRIEF_QUESTION_LENGTH } from "../../../src/dip/constants";
import {
  format,
  isLocale,
  messages as catalog,
  type Locale,
} from "../../../src/i18n";
import { selectForAnswer } from "../../../src/reader/ask";
import { groupedAnswer } from "../../../src/reader/grouped";
import { inferLanguage } from "../../../src/reader/language";
import { mayGenerateAnswer } from "../../../src/reader/request-gate";
import {
  parseProceedingApiIds,
  type AskSelection,
} from "../../../src/reader/selection";
import {
  decorateDossierView,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import styles from "./ask.module.css";
import { AnswerPending } from "./answer-pending";
import { AnswerSection } from "./answer-section";
import { AnswerView } from "./answer-view";
import { AskView } from "./ask-view";
import { DossierSection } from "./dossier-section";
import { toDossierView } from "../../../src/reader/dossier";
import { FollowUp } from "./follow-up";
import { QuestionBlock } from "./question-block";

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

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    p?: string | string[];
    l?: string | string[];
    r?: string | string[];
    a?: string | string[];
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
  // Pins survive "show all": the page shows the union of pinned and matched
  // records, so the count and the sections always describe the same set.
  const ids = parseProceedingApiIds(params.p);
  const retrying = single(params.r) === "1";

  const href = (next: Locale, retry = false, pins = ids, everything = all) => {
    const query = new URLSearchParams({ q: question, l: next });
    if (retry) query.set("r", "1");
    if (everything) query.set("a", "1");
    for (const id of pins) query.append("p", id);
    return `/ask?${query.toString()}`;
  };
  const languageHrefs = { en: href("en"), de: href("de") };
  const retryHref = href(language, true);
  const copyHref = href(language);
  // A stale pin cannot survive the same URL, so retry its question unpinned.
  const unpinnedHref = href(language, false, []);

  const noticeView = (copy: string, retryHref?: string) => (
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
        matched={0}
        shown={0}
        copyHref={copyHref}
        disclaimer={catalog[language].disclaimer.summary}
      />
      <p className={styles.notice}>
        {copy}
        {retryHref ? (
          <>
            {" "}
            <Link className={styles.noticeRetry} href={retryHref}>
              {messages.retry}
            </Link>
          </>
        ) : null}
      </p>
      <FollowUp
        key={`${language}:${question}`}
        language={language}
        messages={messages}
      />
    </AskView>
  );

  if (!question) {
    return (
      <AskView language={language} messages={messages}>
        <p className={styles.notice}>{messages.missing}</p>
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
  if (!mayGenerateAnswer(await headers())) notFound();

  if (question.length > MAX_BRIEF_QUESTION_LENGTH)
    return noticeView(
      format(messages.questionTooLong, { max: MAX_BRIEF_QUESTION_LENGTH }),
    );

  let prisma: ReturnType<typeof database> | undefined;
  let selection: AskSelection;
  try {
    prisma = database();
    selection = await selectForAnswer(prisma, {
      question,
      language,
      proceedingApiIds: ids,
      all,
    });
  } catch (cause) {
    console.error("Ask selection failed", cause);
    selection = {
      kind: "error",
      code: "search_failed",
      message: "The question search is unavailable right now. Try again.",
    };
  } finally {
    await prisma?.$disconnect();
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
    return noticeView(copy, noticeRetryHref);
  }

  const sourceContext: SourceLinkContext = {
    language,
    question,
    ...(ids.length > 0 ? { proceedingApiIds: ids } : {}),
    ...(all ? { all: true } : {}),
  };
  const dossiers = selection.dossiers.map((dossier) =>
    decorateDossierView(toDossierView(dossier, language), sourceContext),
  );
  const shown = dossiers.length;
  // "Show all" keeps the pins and lifts the reading cap.
  const showAllHref =
    !all && shown < selection.matched
      ? href(language, false, ids, true)
      : undefined;
  const answer = shown ? (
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
        sourceContext={sourceContext}
      />
    </Suspense>
  ) : (
    <AnswerView answer={groupedAnswer(language, [], 0)} messages={messages} />
  );

  return (
    <AskView
      language={language}
      messages={messages}
      languageHrefs={languageHrefs}
      skipHref="#answer-section"
    >
      <QuestionBlock
        question={question}
        questionLanguage={questionLanguage}
        language={language}
        messages={messages}
        matched={selection.matched}
        shown={shown}
        copyHref={copyHref}
        showAllHref={showAllHref}
        disclaimer={catalog[language].disclaimer.summary}
      />
      {shown ? (
        <DossierSection
          items={dossiers}
          language={language}
          messages={messages}
        />
      ) : null}
      {answer}
      <FollowUp
        key={`${language}:${question}:${dossiers.map((item) => item.apiId).join(",")}`}
        language={language}
        messages={messages}
        pinnedProceedingIds={dossiers.map((item) => item.apiId)}
        sourceContext={sourceContext}
      />
    </AskView>
  );
}
