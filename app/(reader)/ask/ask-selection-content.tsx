import Link from "next/link";
import { Suspense } from "react";
import {
  format,
  plural,
  type AskMessages,
  type Locale,
} from "../../../src/i18n";
import { toDossierView } from "../../../src/reader/dossier";
import { askAbstainHref } from "../../../src/reader/follow-up";
import { groupedAnswer } from "../../../src/reader/grouped";
import {
  resolveScopeToggle,
  type AskSelection,
} from "../../../src/reader/selection";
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
import { QuestionContextSummary, type ScopeLink } from "./question-block";

type QuestionContextProps = {
  selectionPromise: Promise<AskSelection>;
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
  followUpsEnabled: boolean;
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
  followUpsEnabled,
}: AskSelectionContentProps) {
  const selection = await selectionPromise;
  const abstainHref = askAbstainHref(followUpsEnabled);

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
        {followUpsEnabled ? (
          <FollowUp
            key={`${language}:${question}`}
            language={language}
            messages={messages}
          />
        ) : null}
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
        abstainHref={abstainHref}
        sourceContext={sourceContext}
      />
    </Suspense>
  ) : (
    <AnswerView
      answer={groupedAnswer(language, [], 0)}
      messages={messages}
      abstainHref={abstainHref}
    />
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
      {followUpsEnabled ? (
        <FollowUp
          key={`${language}:${question}:${dossiers.map((item) => item.apiId).join(",")}`}
          language={language}
          messages={messages}
          pinnedProceedingIds={dossiers.map((item) => item.apiId)}
          sourceContext={sourceContext}
        />
      ) : null}
    </>
  );
}
