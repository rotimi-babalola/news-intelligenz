import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { dateText } from "../../_components/display";
import { ArrowLeft } from "../../../../_components/icons";
import { SourceNotice } from "../../_components/notice";
import { database } from "../../../../../src/db";
import {
  getSourceDocumentOutline,
  isSafePdfUrl,
  sourceDocumentUrl,
} from "../../../../../src/dip/documents/source";
import {
  getSourceStep,
  sourceProceedingUrl,
} from "../../../../../src/dip/proceedings/source";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const institutionNames: Record<string, string> = {
  BT: "Bundestag",
  BR: "Bundesrat",
  BV: "Bundesversammlung",
  EK: "Europakammer",
};

export default async function SourceStepPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const prisma = database();
  try {
    const view = await getSourceStep(prisma, id);
    if (!view) notFound();
    const { step, proceedingApiId, proceeding, parentMissing } = view;
    const document = step.document;
    const sections = document
      ? await getSourceDocumentOutline(prisma, document.referenceId, step.apiId)
      : [];
    const date = dateText(step.documentDate);
    return (
      <div className="min-h-screen bg-ground text-ink antialiased">
        <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
          <nav aria-label="Source navigation" className="text-sm">
            <Link
              href={sourceProceedingUrl(proceedingApiId)}
              className="inline-flex items-center gap-1.5 font-medium text-accent underline-offset-4 hover:underline"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to the proceeding timeline
            </Link>
          </nav>

          <SourceNotice />

          <header>
            <p className="text-xs font-semibold tracking-[0.14em] text-accent">
              NEWS INTELLIGENZ / SOURCE
            </p>
            <h1
              className="mt-1 text-2xl font-semibold tracking-tight"
              lang="de"
            >
              {step.title}
            </h1>
            <p className="mt-2 text-sm text-muted">
              <span lang="de">
                {institutionNames[step.institution] ?? step.institution} ·{" "}
                {step.label}
              </span>
              {date ? ` · ${date}` : ""}
            </p>
            {proceeding && (
              <p className="mt-1 text-sm text-muted">
                Proceeding: <span lang="de">{proceeding.title}</span>
              </p>
            )}
          </header>

          {parentMissing && (
            <p className="rounded-lg border border-warn-line bg-warn-surface p-4 text-sm text-warn">
              The parent proceeding record is not stored. Only this step and its
              document reference are available.
            </p>
          )}

          <section
            aria-labelledby="step-text-heading"
            className="rounded-xl border border-hairline bg-surface p-5 shadow-sm"
          >
            <h2 id="step-text-heading" className="text-lg font-semibold">
              Step text
            </h2>
            {step.text ? (
              <p
                className="mt-3 text-sm leading-relaxed whitespace-pre-line"
                lang="de"
              >
                {step.text}
              </p>
            ) : (
              <p className="mt-3 text-sm text-muted">
                No step text is stored for this step.
              </p>
            )}
          </section>

          <section
            aria-labelledby="documents-heading"
            className="rounded-xl border border-hairline bg-surface p-5 shadow-sm"
          >
            <h2 id="documents-heading" className="text-lg font-semibold">
              Document reference
            </h2>
            {document ? (
              <div className="mt-3 space-y-2 text-sm">
                <p className="font-medium">{document.number}</p>
                {dateText(document.date) && (
                  <p className="text-muted">
                    Document date: {dateText(document.date)}
                  </p>
                )}
                <p className="flex flex-wrap gap-4">
                  <Link
                    href={sourceDocumentUrl(document.referenceId, {
                      stepId: step.apiId,
                    })}
                    className="font-medium text-accent underline underline-offset-2"
                  >
                    View stored document pages
                  </Link>
                  {isSafePdfUrl(document.pdfUrl) && (
                    <a
                      href={document.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-accent underline underline-offset-2"
                    >
                      Open PDF
                    </a>
                  )}
                </p>
                {sections.length > 0 && (
                  <div className="pt-2">
                    <h3 className="text-sm font-semibold">Document pages</h3>
                    <ul className="mt-1 space-y-1">
                      {sections.map((section) => (
                        <li
                          key={`${section.startPage}-${section.endPage}-${section.label}`}
                        >
                          <Link
                            href={sourceDocumentUrl(document.referenceId, {
                              page: section.startPage,
                              stepId: step.apiId,
                            })}
                            className="text-accent underline underline-offset-2"
                            lang="de"
                          >
                            {section.label} · {section.title}
                          </Link>{" "}
                          <span className="text-muted">
                            (pages {section.startPage}–{section.endPage})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted">
                No document reference is stored for this step.
              </p>
            )}
          </section>
        </main>
      </div>
    );
  } finally {
    await prisma.$disconnect();
  }
}
