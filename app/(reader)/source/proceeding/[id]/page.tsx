import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { dateText } from "../../_components/display";
import { SourceNotice } from "../../_components/notice";
import { database } from "../../../../../src/db";
import { sourceDocumentUrl } from "../../../../../src/dip/documents/source";
import { sourceStepUrl } from "../../../../../src/dip/proceedings/source";
import { getProceeding } from "../../../../../src/dip/proceedings/timeline";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function SourceProceedingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const prisma = database();
  try {
    const timeline = await getProceeding(prisma, id);
    if (!timeline) notFound();
    return (
      <div className="min-h-screen bg-ground text-ink antialiased">
        <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
          <SourceNotice />
          <header>
            <p className="text-xs font-semibold tracking-[0.14em] text-accent">
              NEWS INTELLIGENZ / SOURCE
            </p>
            <h1
              className="mt-1 text-2xl font-semibold tracking-tight"
              lang="de"
            >
              {timeline.proceeding?.title ?? "Proceeding record missing"}
            </h1>
            {timeline.proceeding && (
              <p className="mt-2 text-sm text-muted" lang="de">
                {timeline.proceeding.type}
                {timeline.proceeding.deliberationState
                  ? ` · ${timeline.proceeding.deliberationState}`
                  : ""}
              </p>
            )}
            {timeline.proceeding?.summary && (
              <p className="mt-3 text-sm leading-relaxed text-ink" lang="de">
                {timeline.proceeding.summary}
              </p>
            )}
          </header>

          {timeline.parentMissing && (
            <p className="rounded-lg border border-warn-line bg-warn-surface p-4 text-sm text-warn">
              The parent proceeding record is not stored. Only its documented
              steps are available.
            </p>
          )}

          <section aria-labelledby="timeline-heading" className="space-y-3">
            <h2 id="timeline-heading" className="text-lg font-semibold">
              Proceeding timeline
            </h2>
            {timeline.steps.length ? (
              <ol className="space-y-3">
                {timeline.steps.map((step) => {
                  const date = dateText(step.documentDate);
                  return (
                    <li
                      key={step.apiId}
                      className="rounded-xl border border-hairline bg-surface p-4 shadow-sm"
                    >
                      <Link
                        href={sourceStepUrl(step.apiId)}
                        className="font-medium text-accent underline-offset-4 hover:underline"
                        lang="de"
                      >
                        {step.title}
                      </Link>
                      <p className="mt-1 text-xs text-muted">
                        <span lang="de">
                          {step.institution} · {step.label}
                        </span>
                        {date ? ` · ${date}` : ""}
                      </p>
                      {step.document && (
                        <p className="mt-1 text-xs">
                          <Link
                            href={sourceDocumentUrl(step.document.referenceId, {
                              stepId: step.apiId,
                            })}
                            className="text-accent underline underline-offset-2"
                          >
                            Document {step.document.number}
                          </Link>
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-sm text-muted">
                No proceeding steps are stored.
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
