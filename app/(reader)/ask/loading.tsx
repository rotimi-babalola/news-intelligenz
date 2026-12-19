"use client";

import { useSearchParams } from "next/navigation";
import { isLocale, messages as catalog, type Locale } from "../../../src/i18n";
import { inferLanguage } from "../../../src/reader/language";
import { parseAskReadingMode } from "../../../src/reader/source-context";
import { AskLoadingSkeleton } from "./ask-skeleton";
import { AskView } from "./ask-view";
import { QuestionBlock } from "./question-block";

function buildLanguageHref(
  params: URLSearchParams,
  question: string,
  language: Locale,
) {
  const query = new URLSearchParams({ q: question, l: language });
  if (params.get("m") === "detailed") query.set("m", "detailed");
  if (params.get("a") === "1") query.set("a", "1");
  for (const id of params.getAll("p")) query.append("p", id);
  return `/ask?${query.toString()}`;
}

// Client route-level loading boundary: reads the destination URL immediately on
// navigation so the shared-element question heading and skeleton mount in the
// same commit as leaving the landing page.
export default function AskLoading() {
  const searchParams = useSearchParams();
  const question = searchParams.get("q")?.trim() ?? "";
  const requested = searchParams.get("l") ?? undefined;
  const language: Locale = isLocale(requested)
    ? requested
    : inferLanguage(question);
  const mode = parseAskReadingMode(searchParams.get("m") ?? undefined);
  const messages = catalog[language].ask;
  const languageHrefs = question
    ? {
        en: buildLanguageHref(searchParams, question, "en"),
        de: buildLanguageHref(searchParams, question, "de"),
      }
    : undefined;

  return (
    <AskView
      language={language}
      messages={messages}
      languageHrefs={languageHrefs}
      skipHref="#answer-section"
    >
      {question ? (
        <QuestionBlock
          question={question}
          questionLanguage={inferLanguage(question)}
          language={language}
          messages={messages}
          loading
          disclaimer={catalog[language].disclaimer.summary}
        />
      ) : null}
      <AskLoadingSkeleton messages={messages} mode={mode} />
    </AskView>
  );
}
