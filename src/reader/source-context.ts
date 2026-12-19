import { MAX_BRIEF_QUESTION_LENGTH } from "../dip/constants";
import { isLocale, type Locale } from "../i18n/types";
import type { ReaderAnswer, ReaderCitation, ReaderClaim } from "./answer";
import type { ReaderAnswerSummary } from "./answer-summary";
import type { DossierViewItem } from "./dossier";
import type { ReaderGroupedAnswer } from "./grouped";
import type { ProceedingsSummary } from "./proceedings-summary";
import { parseProceedingApiIds, PROCEEDING_API_ID_PATTERN } from "./selection";
import type { ReaderSimpleSummary } from "./simple-summary";

export type AskReadingMode = "simple" | "detailed";

export type SourceLinkContext = {
  language: Locale;
  question?: string;
  proceedingApiIds?: readonly string[];
  all?: boolean;
  mode?: "detailed";
};

export type SourceQueryParams = {
  l?: string | string[];
  q?: string | string[];
  p?: string | string[];
  a?: string | string[];
  m?: string | string[];
};

export type SourceBackTarget =
  { kind: "answer"; href: string } | { kind: "home"; href: string };

function single(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

export function parseAskReadingMode(
  value: string | string[] | undefined,
): AskReadingMode {
  return single(value) === "detailed" ? "detailed" : "simple";
}

function validQuestion(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > MAX_BRIEF_QUESTION_LENGTH) return undefined;
  return trimmed;
}

function validProceedingIds(ids: readonly string[] | undefined): string[] {
  if (!ids?.length) return [];
  const unique = new Set<string>();
  for (const id of ids) {
    if (PROCEEDING_API_ID_PATTERN.test(id)) unique.add(id);
  }
  return [...unique];
}

function appendContextParams(
  params: URLSearchParams,
  context: SourceLinkContext,
) {
  params.set("l", context.language);
  const question = validQuestion(context.question);
  if (question) {
    params.set("q", question);
    if (context.mode === "detailed") params.set("m", "detailed");
    if (context.all) params.set("a", "1");
    for (const id of validProceedingIds(context.proceedingApiIds)) {
      params.append("p", id);
    }
  }
}

// Decorates internal /source/... paths with interface language and validated
// /ask return parameters without altering external PDF links or cached briefs.
export function decorateSourceHref(
  href: string,
  context?: SourceLinkContext,
): string {
  if (!context || !href.startsWith("/source/")) return href;
  const [pathAndQuery, hash] = href.split("#", 2);
  const [pathname, existingQuery] = (pathAndQuery ?? href).split("?", 2);
  const params = new URLSearchParams(existingQuery ?? "");
  params.delete("l");
  params.delete("q");
  params.delete("m");
  params.delete("a");
  params.delete("p");
  appendContextParams(params, context);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ""}${hash !== undefined ? `#${hash}` : ""}`;
}

function decorateClaims(
  claims: ReaderClaim[] | undefined,
  context: SourceLinkContext,
): ReaderClaim[] | undefined {
  return claims?.map((claim) => ({
    ...claim,
    citation: {
      ...claim.citation,
      url: decorateSourceHref(claim.citation.url, context),
    },
  }));
}

function decorateReaderAnswer(
  answer: ReaderAnswer,
  context: SourceLinkContext,
): ReaderAnswer {
  return {
    ...answer,
    ...(answer.shortAnswer
      ? { shortAnswer: decorateClaims(answer.shortAnswer, context) }
      : {}),
    ...(answer.context
      ? { context: decorateClaims(answer.context, context) }
      : {}),
    ...(answer.timeline
      ? { timeline: decorateClaims(answer.timeline, context) }
      : {}),
    ...(answer.unresolved
      ? { unresolved: decorateClaims(answer.unresolved, context) }
      : {}),
  };
}

function decorateCitations(
  citations: ReaderCitation[],
  context: SourceLinkContext,
): ReaderCitation[] {
  return citations.map((citation) => ({
    ...citation,
    url: decorateSourceHref(citation.url, context),
  }));
}

function decorateAnswerSummary(
  summary: ReaderAnswerSummary,
  context: SourceLinkContext,
): ReaderAnswerSummary {
  return {
    ...summary,
    ...(summary.leadCitations
      ? { leadCitations: decorateCitations(summary.leadCitations, context) }
      : {}),
    points: summary.points.map((point) => ({
      ...point,
      citations: decorateCitations(point.citations, context),
    })),
  };
}

export function buildAskHref({
  question,
  language,
  mode,
  all,
  proceedingApiIds,
  retry,
}: {
  question: string;
  language: Locale;
  mode?: AskReadingMode;
  all?: boolean;
  proceedingApiIds?: readonly string[];
  retry?: boolean;
}): string {
  const params = new URLSearchParams({ q: question, l: language });
  if (mode === "detailed") params.set("m", "detailed");
  if (retry) params.set("r", "1");
  if (all) params.set("a", "1");
  for (const id of proceedingApiIds ?? []) params.append("p", id);
  return `/ask?${params.toString()}`;
}

function sameSourceUrls(
  a: readonly { url: string }[],
  b: readonly { url: string }[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.url !== b[i]?.url) return false;
  }
  return true;
}

function decorateSimpleSummary(
  summary: ReaderSimpleSummary,
  context: SourceLinkContext,
  decoratedSources?: ReaderSimpleSummary["sources"],
): ReaderSimpleSummary {
  return {
    ...summary,
    ...(summary.leadCitations
      ? { leadCitations: decorateCitations(summary.leadCitations, context) }
      : {}),
    points: summary.points.map((point) => ({
      ...point,
      citations: decorateCitations(point.citations, context),
    })),
    ...(summary.statusCitations
      ? { statusCitations: decorateCitations(summary.statusCitations, context) }
      : {}),
    sources: decoratedSources ?? decorateCitations(summary.sources, context),
  };
}

export function decorateGroupedAnswer(
  answer: ReaderGroupedAnswer,
  context?: SourceLinkContext,
): ReaderGroupedAnswer {
  if (!context) return answer;
  const decoratedCitedSources = answer.citedSources
    ? decorateCitations(answer.citedSources, context)
    : undefined;
  const sharedSimpleSources =
    decoratedCitedSources &&
    answer.citedSources &&
    answer.simpleSummary &&
    (answer.simpleSummary.sources === answer.citedSources ||
      sameSourceUrls(answer.simpleSummary.sources, answer.citedSources))
      ? decoratedCitedSources
      : undefined;
  return {
    ...answer,
    sections: answer.sections.map((section) => ({
      ...section,
      proceeding: {
        ...section.proceeding,
        ...(section.proceeding.documentUrl
          ? {
              documentUrl: decorateSourceHref(
                section.proceeding.documentUrl,
                context,
              ),
            }
          : {}),
      },
      answer: decorateReaderAnswer(section.answer, context),
    })),
    ...(answer.summary
      ? { summary: decorateAnswerSummary(answer.summary, context) }
      : {}),
    ...(answer.simpleSummary
      ? {
          simpleSummary: decorateSimpleSummary(
            answer.simpleSummary,
            context,
            sharedSimpleSources,
          ),
        }
      : {}),
    ...(decoratedCitedSources ? { citedSources: decoratedCitedSources } : {}),
  };
}

export function decorateDossierView(
  item: DossierViewItem,
  context?: SourceLinkContext,
): DossierViewItem {
  if (!context) return item;
  return {
    ...item,
    sourceUrl: decorateSourceHref(item.sourceUrl, context),
    ...(item.documentUrl
      ? { documentUrl: decorateSourceHref(item.documentUrl, context) }
      : {}),
    steps: item.steps.map((step) => ({
      ...step,
      url: decorateSourceHref(step.url, context),
    })),
  };
}

export function decorateProceedingsSummary(
  summary: ProceedingsSummary,
  context?: SourceLinkContext,
): ProceedingsSummary {
  if (!context) return summary;
  return {
    ...summary,
    items: summary.items.map((item) => ({
      ...item,
      sourceUrl: decorateSourceHref(item.sourceUrl, context),
    })),
  };
}

export function buildSourceLanguageHrefs(
  pathname: string,
  context: SourceLinkContext,
  extra: Record<string, string | number | undefined> = {},
): Record<Locale, string> {
  const build = (language: Locale) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) params.set(key, String(value));
    }
    appendContextParams(params, { ...context, language });
    const query = params.toString();
    return `${pathname}${query ? `?${query}` : ""}`;
  };
  return { en: build("en"), de: build("de") };
}

export function parseSourceReturnContext(query: SourceQueryParams): {
  language: Locale;
  context: SourceLinkContext;
  back: SourceBackTarget;
} {
  const requested = single(query.l);
  const language: Locale = isLocale(requested) ? requested : "en";
  const question = validQuestion(single(query.q));
  const proceedingApiIds = parseProceedingApiIds(query.p);
  const all = single(query.a) === "1";
  const mode =
    parseAskReadingMode(query.m) === "detailed" ? "detailed" : undefined;

  if (!question) {
    return {
      language,
      context: { language },
      back: { kind: "home", href: "/" },
    };
  }

  return {
    language,
    context: {
      language,
      question,
      ...(proceedingApiIds.length ? { proceedingApiIds } : {}),
      ...(all ? { all: true } : {}),
      ...(mode ? { mode } : {}),
    },
    back: {
      kind: "answer",
      href: buildAskHref({
        question,
        language,
        mode,
        all,
        proceedingApiIds,
      }),
    },
  };
}
