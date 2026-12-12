import type { DocumentMetadataOnlyReasonCode } from "../dip/documents/excerpts";
import {
  isSafePdfUrl,
  pdfPageUrl,
  pdfUrlHost,
  sourceDocumentUrl,
  type getSourceDocumentPage,
} from "../dip/documents/source";
import { sourceProceedingUrl, sourceStepUrl } from "../dip/proceedings/source";
import { formatLongDate } from "../i18n/format";
import type { Locale } from "../i18n/types";
import {
  formatElectoralTerm,
  localizeDocumentType,
  localizeStepLabel,
  officialInstitutionName,
  type LocalizedLabel,
} from "./dip-labels";
import { formatDocumentPageBlocks } from "./pdf-reflow";
import { decorateSourceHref, type SourceLinkContext } from "./source-context";

type SourceDocumentRecord = Exclude<
  Awaited<ReturnType<typeof getSourceDocumentPage>>,
  { status: "unknown" }
>;

type AvailableDocumentSection = Extract<
  SourceDocumentRecord,
  { status: "available" }
>["section"];

type SourceDocumentBase = {
  referenceId: string;
  page: number;
  documentNumber: string;
  documentType: LocalizedLabel;
  stepLabel: LocalizedLabel | null;
  stepTitle: string;
  proceedingTitle: string | null;
  electoralTermNumber: number | null;
  electoralTermText: string | null;
  formattedDate: string | null;
  publisherOfficial: string;
  pdfHref: string | null;
  pdfHost: string | null;
  stepHref: string;
  proceedingHref: string;
};

export type ProjectedSourceDocumentView =
  | (SourceDocumentBase & {
      status: "available";
      pageCount: number;
      textBlocks: string[];
      section: AvailableDocumentSection;
      previousPageHref: string | null;
      nextPageHref: string | null;
    })
  | (SourceDocumentBase & {
      status: "not-processed";
      reasonKind: "stale" | "missing";
    })
  | (SourceDocumentBase & {
      status: "metadata-only";
      reasonKind: DocumentMetadataOnlyReasonCode;
    })
  | (SourceDocumentBase & {
      status: "page-missing";
      pageCount: number;
    });

const EMPTY_LABEL: LocalizedLabel = { text: "" };

export function projectSourceDocumentView(
  view: SourceDocumentRecord,
  page: number,
  language: Locale,
  context: SourceLinkContext,
  stepParam?: string,
): ProjectedSourceDocumentView {
  const { source } = view;
  const rawDocumentType = source.drucksachetyp ?? source.documentType;
  const documentType =
    localizeDocumentType(rawDocumentType, language) ?? EMPTY_LABEL;
  const stepLabel = localizeStepLabel(source.stepLabel, language);

  const publisherCode = source.issuer ?? source.institution;
  const publisherOfficial = officialInstitutionName(publisherCode);
  const electoralTermNumber = source.proceeding?.electoralTerm ?? null;
  const electoralTermText = formatElectoralTerm(electoralTermNumber, language);
  const formattedDate = source.documentDate
    ? formatLongDate(source.documentDate, language)
    : null;

  const pdfHref = isSafePdfUrl(source.pdfUrl)
    ? pdfPageUrl(source.pdfUrl, page)
    : null;
  const pdfHost = pdfUrlHost(source.pdfUrl);

  const base: SourceDocumentBase = {
    referenceId: source.referenceId,
    page,
    documentNumber: source.documentNumber,
    documentType,
    stepLabel,
    stepTitle: source.stepTitle,
    proceedingTitle: source.proceeding?.title ?? null,
    electoralTermNumber,
    electoralTermText,
    formattedDate,
    publisherOfficial,
    pdfHref,
    pdfHost,
    stepHref: decorateSourceHref(sourceStepUrl(source.stepApiId), context),
    proceedingHref: decorateSourceHref(
      sourceProceedingUrl(source.proceedingApiId),
      context,
    ),
  };

  if (view.status === "not-processed") {
    return {
      ...base,
      status: "not-processed",
      reasonKind: view.reasonCode,
    };
  }
  if (view.status === "metadata-only") {
    return {
      ...base,
      status: "metadata-only",
      reasonKind: view.reasonCode,
    };
  }
  if (view.status === "page-missing") {
    return {
      ...base,
      status: "page-missing",
      pageCount: view.pageCount,
    };
  }

  const pageStepId = stepParam ?? source.stepApiId;
  const previousPageHref =
    view.pageCount > 1 && page > 1
      ? decorateSourceHref(
          sourceDocumentUrl(source.referenceId, {
            page: page - 1,
            stepId: pageStepId,
          }),
          context,
        )
      : null;
  const nextPageHref =
    view.pageCount > 1 && page < view.pageCount
      ? decorateSourceHref(
          sourceDocumentUrl(source.referenceId, {
            page: page + 1,
            stepId: pageStepId,
          }),
          context,
        )
      : null;

  return {
    ...base,
    status: "available",
    pageCount: view.pageCount,
    textBlocks: formatDocumentPageBlocks(view.text),
    section: view.section,
    previousPageHref,
    nextPageHref,
  };
}
