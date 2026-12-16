import {
  shortenOfficialTitle,
  validateProceedingsSummaryResponse,
  type BriefLanguage,
  type Dossier,
  type GeneratedProceedingsSummary,
} from "../dip/explain/index";
import { sourceProceedingUrl } from "../dip/proceedings/source";
import { format, messages as catalog, plural } from "../i18n/index";
import {
  localizeDeliberationState,
  localizeProceedingType,
} from "./dip-labels";
import type { DossierViewItem } from "./dossier";

type ProceedingSummaryItem = {
  proceedingApiId: string;
  // Plain-language topic in the reader's language, or shortened official German title fallback.
  topic: string;
  // Present only when the official title was shortened for the condensed view.
  fullTopic?: string;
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
  const shortened = fields.title ? shortenOfficialTitle(fields.title) : null;
  return {
    proceedingApiId: fields.apiId,
    topic: shortened?.short ?? subject,
    ...(shortened?.full ? { fullTopic: shortened.full } : {}),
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
  const validated = validateProceedingsSummaryResponse(
    generated,
    dossiers.map((dossier) => dossier.apiId),
  );
  if (!validated) {
    return fallbackProceedingsSummary(dossiers, language);
  }

  const validById = new Map(
    validated.items.map((item) => [item.proceedingApiId, item]),
  );

  return {
    language,
    lead: validated.lead,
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
