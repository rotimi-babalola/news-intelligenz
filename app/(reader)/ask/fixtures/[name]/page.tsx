import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { messages as catalog } from "../../../../../src/i18n";
import { withAnswerSummary } from "../../../../../src/reader/answer-summary";
import {
  areAskFollowUpsEnabled,
  askAbstainHref,
} from "../../../../../src/reader/follow-up";
import { inferLanguage } from "../../../../../src/reader/language";
import { groupedAnswer } from "../../../../../src/reader/grouped";
import { fallbackProceedingsSummaryFromViews } from "../../../../../src/reader/proceedings-summary";
import {
  decorateDossierView,
  decorateGroupedAnswer,
  decorateProceedingsSummary,
  type SourceLinkContext,
} from "../../../../../src/reader/source-context";
import { AnswerFailed } from "../../answer-failed";
import { AnswerPending } from "../../answer-pending";
import { AnswerView } from "../../answer-view";
import { AskLoadingSkeleton } from "../../ask-skeleton";
import { AskView } from "../../ask-view";
import { DossierSection } from "../../dossier-section";
import { FollowUp } from "../../follow-up";
import {
  ProceedingsSummaryPending,
  ProceedingsSummaryView,
} from "../../proceedings-summary";
import { QuestionBlock } from "../../question-block";

// Development-only visual QA. The fixtures never render in a production build,
// so illustrative records cannot be mistaken for the live answer page. The
// `state` query renders the lifecycle states the model would otherwise drive.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const states = [
  "loading",
  "summary-pending",
  "pending",
  "retrying",
  "failed",
  "abstain",
] as const;
type FixtureState = (typeof states)[number];

function isState(value: string | undefined): value is FixtureState {
  return value !== undefined && states.includes(value as FixtureState);
}

export default async function FixturePage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<{ state?: string }>;
}) {
  const enabled =
    process.env.NODE_ENV !== "production" || process.env.ASK_FIXTURES === "1";
  if (!enabled) notFound();
  const { name } = await params;
  const requested = (await searchParams).state;
  const state = isState(requested) ? requested : undefined;
  // Loading the frozen JSON is deferred until a fixture is actually requested.
  const { fixtures } = await import("../fixtures");
  const fixture = fixtures[name];
  if (!fixture) notFound();

  const messages = catalog[fixture.language].ask;
  const answer = withAnswerSummary(
    groupedAnswer(fixture.language, fixture.sections, fixture.matched),
    fixture.answerSummary ?? null,
  );
  const loading = state === "loading";
  const abstain = state === "abstain";
  const followUpsEnabled = areAskFollowUpsEnabled();
  const abstainHref = askAbstainHref(followUpsEnabled);
  const copyHref = `/ask?q=${encodeURIComponent(fixture.question)}&l=${fixture.language}`;
  const sourceContext: SourceLinkContext = {
    language: fixture.language,
    question: fixture.question,
    proceedingApiIds: fixture.dossiers.map((item) => item.apiId),
  };
  const dossiers = fixture.dossiers.map((item) =>
    decorateDossierView(item, sourceContext),
  );
  const proceedingsSummary = decorateProceedingsSummary(
    fixture.proceedingsSummary ??
      fallbackProceedingsSummaryFromViews(fixture.dossiers, fixture.language),
    sourceContext,
  );
  const decoratedAnswer = decorateGroupedAnswer(answer, sourceContext);

  return (
    <AskView
      language={fixture.language}
      messages={messages}
      skipHref="#answer-section"
    >
      <QuestionBlock
        question={fixture.question}
        questionLanguage={inferLanguage(fixture.question)}
        language={fixture.language}
        messages={messages}
        matched={fixture.matched}
        shown={abstain || loading ? 0 : fixture.dossiers.length}
        copyHref={copyHref}
        loading={loading}
        example
        exampleNote={fixture.note}
      />
      {loading ? (
        <AskLoadingSkeleton messages={messages} />
      ) : (
        <>
          {abstain ? null : (
            <DossierSection
              items={dossiers}
              summary={
                state === "summary-pending" ? (
                  <ProceedingsSummaryPending
                    count={dossiers.length}
                    language={fixture.language}
                    messages={messages}
                  />
                ) : (
                  <ProceedingsSummaryView
                    summary={proceedingsSummary}
                    language={fixture.language}
                    messages={messages}
                  />
                )
              }
              language={fixture.language}
              messages={messages}
            />
          )}
          {state === "pending" ? (
            <AnswerPending messages={messages} />
          ) : state === "retrying" ? (
            <AnswerPending messages={messages} retrying />
          ) : state === "failed" ? (
            <AnswerFailed messages={messages} retryHref={copyHref} />
          ) : abstain ? (
            <AnswerView
              answer={groupedAnswer(fixture.language, [], 0)}
              messages={messages}
              abstainHref={abstainHref}
            />
          ) : (
            <AnswerView
              answer={decoratedAnswer}
              messages={messages}
              retryHref={copyHref}
              abstainHref={abstainHref}
            />
          )}
          {followUpsEnabled ? (
            <FollowUp
              key={`${fixture.language}:${fixture.question}`}
              language={fixture.language}
              messages={messages}
              sourceContext={sourceContext}
            />
          ) : null}
        </>
      )}
    </AskView>
  );
}
