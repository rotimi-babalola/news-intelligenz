import {
  isSafePdfUrl,
  pdfUrlHost,
  sourceDocumentUrl,
} from "../dip/documents/source";
import {
  sourceProceedingUrl,
  sourceStepUrl,
  type getSourceStep,
} from "../dip/proceedings/source";
import type { ProceedingTimeline } from "../dip/proceedings/timeline";
import { formatLongDate } from "../i18n/format";
import type { Locale } from "../i18n/types";
import {
  formatElectoralTerm,
  localizeDeliberationState,
  localizeDocumentType,
  localizeInstitution,
  localizeProceedingType,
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

function latestIsoDate(candidates: readonly (string | null)[]): string | null {
  let latest: { iso: string; time: number } | null = null;
  for (const iso of candidates) {
    if (!iso) continue;
    const time = Date.parse(iso);
    if (Number.isNaN(time)) continue;
    if (!latest || time > latest.time) {
      latest = { iso, time };
    }
  }
  return latest?.iso ?? null;
}

export function projectSourceProceedingView(
  timeline: ProceedingTimeline,
  language: Locale,
  context: SourceLinkContext,
) {
  const { proceeding, parentMissing } = timeline;
  const type = localizeProceedingType(proceeding?.type ?? null, language);
  const deliberationState = localizeDeliberationState(
    proceeding?.deliberationState ?? null,
    language,
  );
  const electoralTermNumber = proceeding?.electoralTerm ?? null;
  const electoralTermText = formatElectoralTerm(electoralTermNumber, language);
  const latestStepDate = latestIsoDate(
    timeline.steps.map((step) => step.documentDate),
  );
  const evidenceDateIso = latestStepDate ?? proceeding?.documentDate ?? null;
  const evidenceAsOf = evidenceDateIso
    ? formatLongDate(evidenceDateIso, language)
    : null;

  const institutions: string[] = [];
  const seenInstitutions = new Set<string>();
  const seenDocuments = new Set<string>();
  const documents: {
    referenceId: string;
    number: string;
    type: LocalizedLabel;
    title: string;
    date: string | null;
    institution: LocalizedLabel;
    href: string;
    pdfHref: string | null;
  }[] = [];

  const steps = timeline.steps.map((step, index) => {
    const officialInstitution = officialInstitutionName(step.institution);
    if (officialInstitution && !seenInstitutions.has(officialInstitution)) {
      seenInstitutions.add(officialInstitution);
      institutions.push(officialInstitution);
    }

    const localizedInstitution =
      localizeInstitution(step.institution, language) ?? EMPTY_LABEL;
    const localizedStepLabel =
      localizeStepLabel(step.label, language) ?? EMPTY_LABEL;

    const documentHref = step.document
      ? decorateSourceHref(
          sourceDocumentUrl(step.document.referenceId, { stepId: step.apiId }),
          context,
        )
      : null;

    const localizedStepDocType =
      localizeDocumentType(step.documentType, language) ?? EMPTY_LABEL;

    if (step.document && !seenDocuments.has(step.document.referenceId)) {
      seenDocuments.add(step.document.referenceId);
      const rawDocType = step.document.drucksachetyp ?? step.documentType;
      const localizedDocType =
        localizeDocumentType(rawDocType, language) ?? EMPTY_LABEL;
      const docDateIso = step.document.date ?? step.documentDate;
      documents.push({
        referenceId: step.document.referenceId,
        number: step.document.number,
        type: localizedDocType,
        title: step.title,
        date: docDateIso ? formatLongDate(docDateIso, language) : null,
        institution: localizedInstitution,
        href: documentHref!,
        pdfHref: isSafePdfUrl(step.document.pdfUrl)
          ? step.document.pdfUrl
          : null,
      });
    }

    return {
      apiId: step.apiId,
      number: String(index + 1).padStart(2, "0"),
      date: step.documentDate
        ? formatLongDate(step.documentDate, language)
        : null,
      label: localizedStepLabel,
      title: step.title,
      text: step.text,
      institution: localizedInstitution,
      href: decorateSourceHref(sourceStepUrl(step.apiId), context),
      document: step.document
        ? {
            referenceId: step.document.referenceId,
            number: step.document.number,
            type: localizedStepDocType,
            href: documentHref!,
          }
        : null,
    };
  });

  let latestPdfHref: string | null = null;
  for (let i = documents.length - 1; i >= 0; i -= 1) {
    if (documents[i]?.pdfHref) {
      latestPdfHref = documents[i]!.pdfHref;
      break;
    }
  }

  return {
    title: proceeding?.title ?? null,
    type,
    deliberationState,
    electoralTermNumber,
    electoralTermText,
    summary: proceeding?.summary ?? null,
    parentMissing,
    evidenceAsOf,
    institutions,
    steps,
    documents,
    latestPdfHref,
    latestPdfHost: pdfUrlHost(latestPdfHref),
  };
}
