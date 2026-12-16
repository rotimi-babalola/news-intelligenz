import Link from "next/link";
import { Suspense } from "react";
import type { AskMessages, Locale } from "../../../src/i18n";
import { toDossierView } from "../../../src/reader/dossier";
import { groupedAnswer } from "../../../src/reader/grouped";
import type { AskSelection } from "../../../src/reader/selection";
import {
  decorateDossierView,
  type SourceLinkContext,
} from "../../../src/reader/source-context";
import { AnswerPending } from "./answer-pending";
import { AnswerSection } from "./answer-section";
import { AnswerView } from "./answer-view";
import styles from "./ask.module.css";
import { DossierSection } from "./dossier-section";
import { FollowUp } from "./follow-up";
import {
  ProceedingsSummaryPending,
  ProceedingsSummaryStream,
} from "./proceedings-summary";
import { QuestionContextSummary } from "./question-block";

type QuestionContextProps = {
  selectionPromise: Promise<AskSelection>;
  language: Locale;
  messages: AskMessages;
  all: boolean;
  defaultCount: number;
  showAllHref: string;
  showTopHref: string;
};

export async function QuestionContext({
  selectionPromise,
  language,
  messages,
  all,
  defaultCount,
  showAllHref,
  showTopHref,
}: QuestionContextProps) {
  const selection = await selectionPromise;
  if (selection.kind === "error" || selection.dossiers.length === 0) {
    return <p className={styles.contextLine}>{messages.answerLanguage}</p>;
  }
  const shown = selection.dossiers.length;

  return (
    <QuestionContextSummary
      language={language}
      messages={messages}
      matched={selection.matched}
      shown={shown}
      showAllHref={!all && shown < selection.matched ? showAllHref : undefined}
      showTopHref={
        all && shown > defaultCount && selection.matched > defaultCount
          ? showTopHref
          : undefined
      }
      defaultCount={defaultCount}
    />
  );
}

type AskSelectionContentProps = {
  selectionPromise: Promise<AskSelection>;
  question: string;
  language: Locale;
  ids: string[];
  all: boolean;
  retrying: boolean;
  messages: AskMessages;
  retryHref: string;
  copyHref: string;
  unpinnedHref: string;
};

export async function AskSelectionContent({
  selectionPromise,
  question,
  language,
  ids,
  all,
  retrying,
  messages,
  retryHref,
  copyHref,
  unpinnedHref,
}: AskSelectionContentProps) {
  const selection = await selectionPromise;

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
  };
  const dossiers = selection.dossiers.map((dossier) =>
    decorateDossierView(toDossierView(dossier, language), sourceContext),
  );
  const shown = dossiers.length;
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

  const summaryKey = `${language}:${question}:${all ? "1" : "0"}:${dossiers.map((item) => item.apiId).join(",")}`;

  return (
    <>
      {shown ? (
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
              />
            </Suspense>
          }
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
    </>
  );
}
