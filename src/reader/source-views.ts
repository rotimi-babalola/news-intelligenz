import { isSafePdfUrl, sourceDocumentUrl } from "../dip/documents/source";
import {
  sourceProceedingUrl,
  type getSourceStep,
} from "../dip/proceedings/source";
import { formatLongDate } from "../i18n/format";
import type { Locale } from "../i18n/types";
import {
  formatElectoralTerm,
  localizeDocumentType,
  localizeInstitution,
  localizeStepLabel,
  officialInstitutionName,
  type LocalizedLabel,
} from "./dip-labels";
import { decorateSourceHref, type SourceLinkContext } from "./source-context";

type SourceStepRecord = NonNullable<Awaited<ReturnType<typeof getSourceStep>>>;

type DocumentOutlineSection = {
  label: string;
  title: string;
  startPage: number;
  endPage: number;
};

const EMPTY_LABEL: LocalizedLabel = { text: "" };

export function projectSourceStepView(
  view: SourceStepRecord,
  sections: DocumentOutlineSection[],
  language: Locale,
  context: SourceLinkContext,
) {
  const { step, proceeding, proceedingApiId, parentMissing } = view;
  const rawHeading = step.label || step.title;
  const heading = localizeStepLabel(rawHeading, language) ?? EMPTY_LABEL;
  const subtitle =
    proceeding?.title ?? (step.title !== rawHeading ? step.title : null);
  const formattedDate = step.documentDate
    ? formatLongDate(step.documentDate, language)
    : null;
  const institutionMeta =
    localizeInstitution(step.institution, language) ?? EMPTY_LABEL;
  const officialInstitution = officialInstitutionName(step.institution);
  const electoralTermText = formatElectoralTerm(
    proceeding?.electoralTerm ?? null,
    language,
  );

  const rawDocumentType = step.document?.drucksachetyp ?? step.documentType;
  const localizedDocType =
    localizeDocumentType(rawDocumentType, language) ?? EMPTY_LABEL;

  const linkedDocument = step.document
    ? {
        referenceId: step.document.referenceId,
        number: step.document.number,
        type: localizedDocType,
        officialLabel: `${step.documentType} ${step.document.number}`,
        title: step.title,
        date: step.document.date
          ? formatLongDate(step.document.date, language)
          : null,
        href: decorateSourceHref(
          sourceDocumentUrl(step.document.referenceId, { stepId: step.apiId }),
          context,
        ),
        pdfHref: isSafePdfUrl(step.document.pdfUrl)
          ? step.document.pdfUrl
          : null,
        sections: sections.map((section) => ({
          ...section,
          href: decorateSourceHref(
            sourceDocumentUrl(step.document!.referenceId, {
              page: section.startPage,
              stepId: step.apiId,
            }),
            context,
          ),
        })),
      }
    : null;

  return {
    heading,
    subtitle,
    formattedDate,
    institutionMeta,
    officialInstitution,
    electoralTermText,
    parentMissing,
    stepText: step.text,
    stepTitle: step.title,
    linkedDocument,
    proceedingTitle: proceeding?.title ?? null,
    proceedingHref: decorateSourceHref(
      sourceProceedingUrl(proceedingApiId),
      context,
    ),
  };
}
