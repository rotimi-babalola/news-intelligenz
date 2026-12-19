import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { messages as catalog } from "../../../../../src/i18n";
import { withAnswerSummary } from "../../../../../src/reader/answer-summary";
import { inferLanguage } from "../../../../../src/reader/language";
import { groupedAnswer } from "../../../../../src/reader/grouped";
import { fallbackProceedingsSummaryFromViews } from "../../../../../src/reader/proceedings-summary";
import { withSimpleSummary } from "../../../../../src/reader/simple-summary";
import {
  decorateDossierView,
  decorateGroupedAnswer,
  decorateProceedingsSummary,
  parseAskReadingMode,
  type AskReadingMode,
  type SourceLinkContext,
} from "../../../../../src/reader/source-context";
import { AnswerFailed } from "../../answer-failed";
import { AnswerPending } from "../../answer-pending";
import { AnswerView } from "../../answer-view";
import { AskLoadingSkeleton } from "../../ask-skeleton";
import { AskView } from "../../ask-view";
import { DossierSection } from "../../dossier-section";
import { FollowUp } from "../../follow-up";
import { ModeSwitcher } from "../../mode-switcher";
import {
  ProceedingsSummaryPending,
  ProceedingsSummaryView,
} from "../../proceedings-summary";
import { QuestionBlock } from "../../question-block";
import {
  SimpleAnswerFailed,
  SimpleAnswerPending,
  SimpleAnswerView,
} from "../../simple-answer";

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
  "abstain-matched",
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
  searchParams: Promise<{ state?: string; m?: string | string[] }>;
}) {
  const enabled =
    process.env.NODE_ENV !== "production" || process.env.ASK_FIXTURES === "1";
  if (!enabled) notFound();
  const { name } = await params;
  const query = await searchParams;
  const requested = query.state;
  const state = isState(requested) ? requested : undefined;
  const mode = parseAskReadingMode(query.m);
  // Loading the frozen JSON is deferred until a fixture is actually requested.
  const { fixtures } = await import("../fixtures");
  const fixture = fixtures[name];
  if (!fixture) notFound();

  const messages = catalog[fixture.language].ask;
  const loading = state === "loading";
  const abstain = state === "abstain";
  const abstainMatched = state === "abstain-matched";
  const sections = abstainMatched
    ? fixture.sections.map((section) => ({
        proceeding: section.proceeding,
        reason: "abstain" as const,
        brief: {
          proceedingApiId: section.proceeding.apiId,
          question: fixture.question,
          language: fixture.language,
          answerConfidence: "abstain" as const,
          retrievalRelevance: 0.5,
          claims: {
            answer: [],
            matter: [],
            stage: [],
            steps: [],
            documents: [],
            unresolved: [],
          },
          missing: [],
          qualification: null,
        },
      }))
    : fixture.sections;
  const baseAnswer = groupedAnswer(fixture.language, sections, fixture.matched);
  const answer =
    mode === "simple"
      ? withSimpleSummary(
          baseAnswer,
          abstainMatched ? null : (fixture.simpleSummary ?? null),
        )
      : withAnswerSummary(
          baseAnswer,
          abstainMatched ? null : (fixture.answerSummary ?? null),
        );
  const fixtureHref = (nextMode: AskReadingMode) => {
    const search = new URLSearchParams();
    if (nextMode === "detailed") search.set("m", "detailed");
    if (state) search.set("state", state);
    const qs = search.toString();
    return `/ask/fixtures/${name}${qs ? `?${qs}` : ""}`;
  };
  const simpleHref = fixtureHref("simple");
  const detailedHref = fixtureHref("detailed");
  const copyParams = new URLSearchParams({
    q: fixture.question,
    l: fixture.language,
  });
  if (mode === "detailed") copyParams.set("m", "detailed");
  const copyHref = `/ask?${copyParams.toString()}`;
  const sourceContext: SourceLinkContext = {
    language: fixture.language,
    question: fixture.question,
    proceedingApiIds: fixture.dossiers.map((item) => item.apiId),
    ...(mode === "detailed" ? { mode: "detailed" } : {}),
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
  const emptyAbstainAnswer = groupedAnswer(fixture.language, [], 0);
  const isSimple = mode === "simple";

  const answerSlot =
    state === "pending" || state === "retrying" ? (
      isSimple ? (
        <SimpleAnswerPending
          messages={messages}
          retrying={state === "retrying"}
        />
      ) : (
        <AnswerPending messages={messages} retrying={state === "retrying"} />
      )
    ) : state === "failed" ? (
      isSimple ? (
        <SimpleAnswerFailed
          messages={messages}
          retryHref={copyHref}
          detailedHref={detailedHref}
        />
      ) : (
        <AnswerFailed messages={messages} retryHref={copyHref} />
      )
    ) : isSimple ? (
      <SimpleAnswerView
        answer={abstain ? emptyAbstainAnswer : decoratedAnswer}
        messages={messages}
        detailedHref={detailedHref}
        retryHref={abstain ? undefined : copyHref}
      />
    ) : (
      <AnswerView
        answer={abstain ? emptyAbstainAnswer : decoratedAnswer}
        messages={messages}
        retryHref={abstain ? undefined : copyHref}
      />
    );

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
        <AskLoadingSkeleton messages={messages} mode={mode} />
      ) : (
        <>
          {abstain ? null : (
            <ModeSwitcher
              mode={mode}
              simpleHref={simpleHref}
              detailedHref={detailedHref}
              messages={messages}
            />
          )}
          {!isSimple && !abstain ? (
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
          ) : null}
          {answerSlot}
          <FollowUp
            key={`${fixture.language}:${fixture.question}`}
            language={fixture.language}
            messages={messages}
            sourceContext={sourceContext}
          />
        </>
      )}
    </AskView>
  );
}
