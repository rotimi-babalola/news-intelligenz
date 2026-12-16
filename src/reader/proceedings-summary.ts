import type {
  BriefLanguage,
  Dossier,
  GeneratedProceedingsSummary,
  ProceedingsSummaryPromptItem,
} from "../dip/explain/index";
import { sourceProceedingUrl } from "../dip/proceedings/source";
import { format, messages as catalog, plural } from "../i18n/index";
import {
  localizeDeliberationState,
  localizeProceedingType,
  localizeStepLabel,
} from "./dip-labels";
import type { DossierViewItem } from "./dossier";

type ProceedingSummaryItem = {
  proceedingApiId: string;
  // Plain-language topic in the reader's language, or official German title fallback.
  topic: string;
  topicLang?: "de";
  type: string | null;
  typeLang?: "de";
  stage: string | null;
  stageLang?: "de";
  lastActivity: string | null;
  relevance: string;
  sourceUrl: string;
};

export type ProceedingsSummary = {
  language: BriefLanguage;
  lead: string;
  items: ProceedingSummaryItem[];
  // Set when deterministic metadata fallback was used instead of a model summary.
  fallback?: boolean;
};

const MAX_PROMPT_STEPS = 6;
const MAX_PROMPT_EXCERPTS = 3;
const MAX_EXCERPT_CHARS = 280;

function trimExcerpt(text: string): string {
  const normalized = text.trim().replace(/\s+/g, " ");
  if (normalized.length <= MAX_EXCERPT_CHARS) return normalized;
  return `${normalized.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

function topExcerpts(dossier: Dossier): string[] {
  const excerpts: string[] = [];
  const seen = new Set<string>();
  for (const hit of dossier.evidence) {
    const candidate =
      hit.entity === "dokument"
        ? hit.excerpt.status === "excerpt-eligible"
          ? hit.passage
          : null
        : (hit.summary ?? hit.title);
    if (!candidate) continue;
    const snippet = trimExcerpt(candidate);
    if (!snippet || seen.has(snippet)) continue;
    seen.add(snippet);
    excerpts.push(snippet);
    if (excerpts.length >= MAX_PROMPT_EXCERPTS) break;
  }
  return excerpts;
}

export function buildProceedingsPromptItems(
  dossiers: readonly Dossier[],
  language: BriefLanguage,
): ProceedingsSummaryPromptItem[] {
  return dossiers.map((dossier) => {
    const type = localizeProceedingType(dossier.type, language);
    const stage = localizeDeliberationState(
      dossier.deliberationState,
      language,
    );
    return {
      proceedingApiId: dossier.apiId,
      title: dossier.title,
      type: type?.text ?? dossier.type,
      deliberationState: stage?.text ?? dossier.deliberationState,
      firstActivity: dossier.firstActivity,
      lastActivity: dossier.lastActivity,
      steps: dossier.steps.slice(-MAX_PROMPT_STEPS).map((step) => ({
        date: step.documentDate,
        institution: step.institution,
        label:
          localizeStepLabel(step.label || step.title, language)?.text ??
          step.label,
      })),
      excerpts: topExcerpts(dossier),
    };
  });
}

function buildFallbackItem(
  fields: {
    apiId: string;
    title: string | null;
    type: string | null;
    typeLang?: "de";
    stage: string | null;
    stageLang?: "de";
    lastActivity: string | null;
    stepCount: number;
    sourceUrl: string;
  },
  language: BriefLanguage,
): ProceedingSummaryItem {
  const copy = catalog[language].ask.record.summaryFallback;
  const subject = fields.type ?? copy.topicFallback;
  const relevance =
    fields.stepCount === 0
      ? format(copy.relevanceNoSteps, { type: subject })
      : format(plural(language, fields.stepCount, copy.relevanceSteps), {
          type: subject,
        });
  return {
    proceedingApiId: fields.apiId,
    topic: fields.title ?? subject,
    ...(fields.title && language === "en" ? { topicLang: "de" as const } : {}),
    type: fields.type,
    ...(fields.typeLang ? { typeLang: fields.typeLang } : {}),
    stage: fields.stage,
    ...(fields.stageLang ? { stageLang: fields.stageLang } : {}),
    lastActivity: fields.lastActivity,
    relevance,
    sourceUrl: fields.sourceUrl,
  };
}

function fallbackItemFromDossier(
  dossier: Dossier,
  language: BriefLanguage,
): ProceedingSummaryItem {
  const type = localizeProceedingType(dossier.type, language);
  const stage = localizeDeliberationState(dossier.deliberationState, language);
  return buildFallbackItem(
    {
      apiId: dossier.apiId,
      title: dossier.title,
      type: type?.text ?? null,
      typeLang: type?.lang,
      stage: stage?.text ?? null,
      stageLang: stage?.lang,
      lastActivity: dossier.lastActivity,
      stepCount: dossier.steps.length,
      sourceUrl: sourceProceedingUrl(dossier.apiId),
    },
    language,
  );
}

function fallbackLead(count: number, language: BriefLanguage): string {
  return plural(
    language,
    count,
    catalog[language].ask.record.summaryFallback.lead,
  );
}

export function fallbackProceedingsSummary(
  dossiers: readonly Dossier[],
  language: BriefLanguage,
): ProceedingsSummary {
  return {
    language,
    lead: fallbackLead(dossiers.length, language),
    items: dossiers.map((dossier) =>
      fallbackItemFromDossier(dossier, language),
    ),
    fallback: true,
  };
}

export function fallbackProceedingsSummaryFromViews(
  items: readonly DossierViewItem[],
  language: BriefLanguage,
): ProceedingsSummary {
  return {
    language,
    lead: fallbackLead(items.length, language),
    items: items.map((item) =>
      buildFallbackItem(
        {
          apiId: item.apiId,
          title: item.title,
          type: item.type,
          typeLang: item.typeLang,
          stage: item.stage,
          stageLang: item.stageLang,
          lastActivity: item.lastActivity,
          stepCount: item.steps.length,
          sourceUrl: item.sourceUrl,
        },
        language,
      ),
    ),
    fallback: true,
  };
}

// Combines validated model summary items with deterministic localized metadata
// and validated /source/proceeding/... links in the exact shown reading order.
export function assembleProceedingsSummary(
  generated: GeneratedProceedingsSummary | null,
  dossiers: readonly Dossier[],
  language: BriefLanguage,
): ProceedingsSummary {
  if (!dossiers.length) {
    return fallbackProceedingsSummary([], language);
  }
  const lead = generated?.lead.trim() ?? "";
  const shownIds = new Set(dossiers.map((dossier) => dossier.apiId));
  const validById = new Map<string, { topic: string; relevance: string }>();

  for (const item of generated?.items ?? []) {
    const id = item.proceedingApiId.trim();
    const topic = item.topic.trim();
    const relevance = item.relevance.trim();
    if (!id || !shownIds.has(id) || validById.has(id) || !topic || !relevance)
      continue;
    validById.set(id, { topic, relevance });
  }

  if (!lead || validById.size === 0) {
    return fallbackProceedingsSummary(dossiers, language);
  }

  return {
    language,
    lead,
    items: dossiers.map((dossier) => {
      const modelItem = validById.get(dossier.apiId);
      if (!modelItem) return fallbackItemFromDossier(dossier, language);
      const type = localizeProceedingType(dossier.type, language);
      const stage = localizeDeliberationState(
        dossier.deliberationState,
        language,
      );
      return {
        proceedingApiId: dossier.apiId,
        topic: modelItem.topic,
        type: type?.text ?? null,
        ...(type?.lang ? { typeLang: type.lang } : {}),
        stage: stage?.text ?? null,
        ...(stage?.lang ? { stageLang: stage.lang } : {}),
        lastActivity: dossier.lastActivity,
        relevance: modelItem.relevance,
        sourceUrl: sourceProceedingUrl(dossier.apiId),
      };
    }),
  };
}
