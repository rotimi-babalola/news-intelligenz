import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { database } from "../../../../../src/db";
import {
  getSourceDocumentPage,
  sourceDocumentUrl,
} from "../../../../../src/dip/documents/source";
import { format, messages as catalog } from "../../../../../src/i18n";
import {
  buildSourceLanguageHrefs,
  parseSourceReturnContext,
  type SourceQueryParams,
} from "../../../../../src/reader/source-context";
import { projectSourceDocumentView } from "../../../../../src/reader/source-document";
import { SourceShell } from "../../_components/source-shell";
import { DocumentExcerpt } from "./document-excerpt";
import { DocumentSidebar } from "./document-sidebar";
import { DocumentUnavailable } from "./document-unavailable";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function pageNumber(raw: string | string[] | undefined) {
  if (raw === undefined) return 1;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const page = Number(raw);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

export default async function SourceDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ referenceId: string }>;
  searchParams: Promise<
    SourceQueryParams & {
      page?: string | string[];
      step?: string | string[];
    }
  >;
}) {
  const { referenceId } = await params;
  const query = await searchParams;
  const page = pageNumber(query.page);
  const stepId = query.step;
  if (
    !/^\d+$/.test(referenceId) ||
    page === null ||
    (stepId !== undefined &&
      (typeof stepId !== "string" || !/^\d+$/.test(stepId)))
  )
    notFound();

  const { language, context, back } = parseSourceReturnContext(query);
  const messages = catalog[language].source;
  const copy = messages.document;

  const prisma = database();
  try {
    const view = await getSourceDocumentPage(prisma, referenceId, page, stepId);
    if (view.status === "unknown") notFound();

    const projected = projectSourceDocumentView(
      view,
      page,
      language,
      context,
      stepId,
    );
    const languageHrefs = buildSourceLanguageHrefs(
      sourceDocumentUrl(referenceId),
      context,
      {
        ...(query.page !== undefined ? { page } : {}),
        ...(stepId !== undefined ? { step: stepId } : {}),
      },
    );

    const eyebrow =
      projected.status === "available"
        ? copy.eyebrow
        : projected.status === "not-processed"
          ? copy.eyebrowNotProcessed
          : projected.status === "metadata-only"
            ? copy.eyebrowMetadataOnly
            : copy.eyebrowPageMissing;

    const title =
      projected.proceedingTitle ??
      projected.stepTitle ??
      format(copy.headingFallback, { number: projected.documentNumber });
    const titleLang =
      projected.proceedingTitle || projected.stepTitle ? "de" : undefined;
    const subtitle =
      projected.stepTitle && projected.stepTitle !== title
        ? projected.stepTitle
        : null;

    const meta = (
      <>
        <span lang={projected.documentType.lang}>
          {projected.documentType.text}
        </span>{" "}
        {projected.documentNumber} · {format(copy.metaPage, { page })}
        {projected.formattedDate ? ` · ${projected.formattedDate}` : ""}
        {projected.electoralTermText ? ` · ${projected.electoralTermText}` : ""}
      </>
    );

    const anchors =
      projected.status === "available"
        ? [
            { href: "#document-excerpt", label: copy.anchorExcerpt },
            { href: "#related-step", label: copy.anchorStep },
          ]
        : [];

    return (
      <SourceShell
        language={language}
        messages={messages}
        languageHrefs={languageHrefs}
        back={back}
        eyebrow={eyebrow}
        title={title}
        titleLang={titleLang}
        subtitle={subtitle}
        subtitleLang="de"
        meta={meta}
        anchors={anchors}
        sidebar={
          <DocumentSidebar
            projected={projected}
            language={language}
            messages={messages}
          />
        }
      >
        {projected.status === "available" ? (
          <DocumentExcerpt projected={projected} messages={messages} />
        ) : (
          <DocumentUnavailable
            projected={projected}
            language={language}
            messages={messages}
          />
        )}
      </SourceShell>
    );
  } finally {
    await prisma.$disconnect();
  }
}
