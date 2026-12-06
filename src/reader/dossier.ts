import type { BriefLanguage, Dossier } from "../dip/explain/types";
import { isSafePdfUrl, sourceDocumentUrl } from "../dip/documents/source";
import { sourceProceedingUrl, sourceStepUrl } from "../dip/proceedings/source";
import {
  localizeDeliberationState,
  localizeProceedingType,
  localizeStepLabel,
} from "./dip-labels";

export type DossierStepView = {
  apiId: string;
  label: string;
  // Set only when an English reader falls back to stored German text.
  labelLang?: "de";
  title: string;
  date: string | null;
  url: string;
  pdfUrl?: string;
};

export type DossierViewItem = {
  apiId: string;
  // The DIP title is German until a reviewed translation exists.
  title: string | null;
  type: string | null;
  // Set when the value is the stored German rather than a translation.
  typeLang?: "de";
  stage: string | null;
  stageLang?: "de";
  lastActivity: string | null;
  sourceUrl: string;
  // The source view of the document the section is about, when one exists.
  documentUrl?: string;
  steps: DossierStepView[];
};

// Where the reader checks the document itself (processing status and pages)
// rather than the step that references it.
export function sectionDocumentUrl(dossier: Dossier): string | undefined {
  const step = dossier.steps.find((item) => item.document !== null);
  return step?.document
    ? sourceDocumentUrl(step.document.referenceId, { stepId: step.apiId })
    : undefined;
}

// The record, shaped for reading: no raw record fields, one step per entry with
// the stored source view behind it.
export function toDossierView(
  dossier: Dossier,
  language: BriefLanguage,
): DossierViewItem {
  const type = localizeProceedingType(dossier.type, language);
  const stage = localizeDeliberationState(dossier.deliberationState, language);
  const documentUrl = sectionDocumentUrl(dossier);
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: type?.text ?? null,
    ...(type?.lang ? { typeLang: type.lang } : {}),
    stage: stage?.text ?? null,
    ...(stage?.lang ? { stageLang: stage.lang } : {}),
    lastActivity: dossier.lastActivity,
    sourceUrl: sourceProceedingUrl(dossier.apiId),
    ...(documentUrl ? { documentUrl } : {}),
    steps: dossier.steps.map((step) => {
      const pdfUrl = step.document?.pdfUrl ?? null;
      const label = localizeStepLabel(step.label || step.title, language);
      return {
        apiId: step.apiId,
        label: label?.text ?? "",
        ...(label?.lang ? { labelLang: label.lang } : {}),
        title: step.title,
        date: step.documentDate,
        url: sourceStepUrl(step.apiId),
        ...(isSafePdfUrl(pdfUrl) ? { pdfUrl } : {}),
      };
    }),
  };
}
