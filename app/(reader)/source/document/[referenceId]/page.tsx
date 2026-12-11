import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { dateText } from "../../_components/display";
import { ArrowLeft, ArrowRight } from "../../../../_components/icons";
import { SourceNotice } from "../../_components/notice";
import { database } from "../../../../../src/db";
import {
  getSourceDocumentPage,
  isSafePdfUrl,
  pdfPageUrl,
  sourceDocumentUrl,
} from "../../../../../src/dip/documents/source";
import {
  sourceProceedingUrl,
  sourceStepUrl,
} from "../../../../../src/dip/proceedings/source";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function pageNumber(raw: string | string[] | undefined) {
  if (raw === undefined) return 1;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const page = Number(raw);
  return page >= 1 ? page : null;
}

export default async function SourceDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ referenceId: string }>;
  searchParams: Promise<{
    page?: string | string[];
    step?: string | string[];
  }>;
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
  const prisma = database();
  try {
    const view = await getSourceDocumentPage(prisma, referenceId, page, stepId);
    if (view.status === "unknown") notFound();
    const { source } = view;
    const pdfHref = isSafePdfUrl(source.pdfUrl)
      ? pdfPageUrl(source.pdfUrl, page)
      : null;
    return (
      <div className="min-h-screen bg-ground text-ink antialiased">
        <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
          <nav
            aria-label="Source navigation"
            className="flex flex-wrap gap-4 text-sm"
          >
            <Link
              href={sourceStepUrl(source.stepApiId)}
              className="inline-flex items-center gap-1.5 font-medium text-accent underline-offset-4 hover:underline"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to the proceeding step
            </Link>
            <Link
              href={sourceProceedingUrl(source.proceedingApiId)}
              className="font-medium text-accent underline-offset-4 hover:underline"
            >
              Proceeding timeline
            </Link>
          </nav>

          <SourceNotice />

          <header>
            <p className="text-xs font-semibold tracking-[0.14em] text-accent">
              NEWS INTELLIGENZ / SOURCE
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">
              Document {source.documentNumber}
            </h1>
            <p className="mt-2 text-sm text-muted">
              Page {page}
              {dateText(source.documentDate)
                ? ` · ${dateText(source.documentDate)}`
                : ""}
            </p>
            <p className="mt-2 text-sm">
              {pdfHref ? (
                <a
                  href={pdfHref}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-accent underline underline-offset-2"
                >
                  Open PDF at page {page}
                </a>
              ) : (
                <span className="text-muted">
                  No original PDF link is stored for this document.
                </span>
              )}
            </p>
          </header>

          {(view.status === "metadata-only" ||
            view.status === "not-processed") && (
            <section
              aria-labelledby="unavailable-heading"
              className="rounded-xl border border-warn-line bg-warn-surface p-5"
            >
              <h2
                id="unavailable-heading"
                className="text-lg font-semibold text-warn"
              >
                {view.status === "not-processed"
                  ? "PDF not processed"
                  : "Document text not available"}
              </h2>
              <p className="mt-2 text-sm text-warn">{view.reason}</p>
              <p className="mt-2 text-sm text-warn">
                {pdfHref
                  ? "The stored page text is not available for this document. The original PDF is linked above."
                  : "The stored page text and an original PDF link are not available for this document."}
              </p>
            </section>
          )}

          {view.status === "page-missing" && (
            <section
              aria-labelledby="page-missing-heading"
              className="rounded-xl border border-warn-line bg-warn-surface p-5"
            >
              <h2
                id="page-missing-heading"
                className="text-lg font-semibold text-warn"
              >
                Page {page} is not stored
              </h2>
              <p className="mt-2 text-sm text-warn">
                This document has {view.pageCount}{" "}
                {view.pageCount === 1 ? "stored page" : "stored pages"}. Only
                stored page text can be shown; the original PDF is linked above.
              </p>
            </section>
          )}

          {view.status === "available" && (
            <article className="rounded-xl border border-hairline bg-surface p-5 shadow-sm">
              {view.section && (
                <p className="text-xs font-medium text-muted">
                  <span lang="de">
                    {view.section.label} · {view.section.title}
                  </span>
                  {" · pages "}
                  {view.section.startPage}–{view.section.endPage}
                </p>
              )}
              <h2 className="mt-2 text-lg font-semibold">Stored page text</h2>
              <p
                className="mt-3 text-sm leading-relaxed whitespace-pre-line"
                lang="de"
              >
                {view.text}
              </p>
            </article>
          )}

          {view.status === "available" && view.pageCount > 1 && (
            <nav
              aria-label="Document pages"
              className="flex items-center justify-between gap-4 text-sm"
            >
              {page > 1 ? (
                <Link
                  href={sourceDocumentUrl(referenceId, {
                    page: page - 1,
                    stepId: source.stepApiId,
                  })}
                  className="inline-flex items-center gap-1.5 font-medium text-accent underline underline-offset-2"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Previous page
                </Link>
              ) : (
                <span />
              )}
              <span className="text-muted">
                Page {page} of {view.pageCount}
              </span>
              {page < view.pageCount ? (
                <Link
                  href={sourceDocumentUrl(referenceId, {
                    page: page + 1,
                    stepId: source.stepApiId,
                  })}
                  className="inline-flex items-center gap-1.5 font-medium text-accent underline underline-offset-2"
                >
                  Next page
                  <ArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </main>
      </div>
    );
  } finally {
    await prisma.$disconnect();
  }
}
