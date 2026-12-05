import type { BriefLanguage, Dossier } from "../../../src/dip/explain/types";
import {
  isSafePdfUrl,
  sourceDocumentUrl,
} from "../../../src/dip/documents/source";
import {
  sourceProceedingUrl,
  sourceStepUrl,
} from "../../../src/dip/proceedings/source";
import {
  deliberationStateLabel,
  isDeliberationStateTranslated,
  isProceedingTypeTranslated,
  isStepLabelTranslated,
  proceedingTypeLabel,
  stepLabelText,
} from "../../../src/reader/dip-labels";

export type DossierStepView = {
  apiId: string;
  label: string;
  // False when the label is the stored German text rather than a glossary
  // translation; the card marks it with lang="de".
  labelTranslated: boolean;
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
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: proceedingTypeLabel(dossier.type, language),
    typeLang: isProceedingTypeTranslated(dossier.type, language)
      ? undefined
      : "de",
    stage: deliberationStateLabel(dossier.deliberationState, language),
    stageLang:
      dossier.deliberationState &&
      !isDeliberationStateTranslated(dossier.deliberationState, language)
        ? "de"
        : undefined,
    lastActivity: dossier.lastActivity,
    sourceUrl: sourceProceedingUrl(dossier.apiId),
    documentUrl: sectionDocumentUrl(dossier),
    steps: dossier.steps.map((step) => {
      const pdfUrl = step.document?.pdfUrl ?? null;
      return {
        apiId: step.apiId,
        label: stepLabelText(step.label, language) ?? step.label,
        labelTranslated: isStepLabelTranslated(step.label, language),
        title: step.title,
        date: step.documentDate,
        url: sourceStepUrl(step.apiId),
        pdfUrl: isSafePdfUrl(pdfUrl) ? pdfUrl : undefined,
      };
    }),
  };
}
