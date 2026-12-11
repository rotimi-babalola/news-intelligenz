import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { database } from "../../../../../src/db";
import { sourceProceedingUrl } from "../../../../../src/dip/proceedings/source";
import { getProceeding } from "../../../../../src/dip/proceedings/timeline";
import { format, messages as catalog, plural } from "../../../../../src/i18n";
import {
  buildSourceLanguageHrefs,
  parseSourceReturnContext,
  type SourceQueryParams,
} from "../../../../../src/reader/source-context";
import { projectSourceProceedingView } from "../../../../../src/reader/source-views";
import { ArrowRight } from "../../../../_components/icons";
import { SourceShell } from "../../_components/source-shell";
import styles from "../../source.module.css";
import { ProceedingSidebar } from "./proceeding-sidebar";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function SourceProceedingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SourceQueryParams>;
}) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const { language, context, back } = parseSourceReturnContext(
    await searchParams,
  );
  const messages = catalog[language].source;
  const copy = messages.proceeding;

  const prisma = database();
  try {
    const timeline = await getProceeding(prisma, id);
    if (!timeline) notFound();
    const projected = projectSourceProceedingView(timeline, language, context);
    const languageHrefs = buildSourceLanguageHrefs(
      sourceProceedingUrl(id),
      context,
    );

    const anchors = [
      { href: "#proceeding-timeline", label: copy.anchorTimeline },
      { href: "#proceeding-documents", label: copy.anchorDocuments },
    ];

    const metaParts: React.ReactNode[] = [];
    if (projected.type) {
      metaParts.push(
        <span key="type" lang={projected.type.lang}>
          {projected.type.text}
        </span>,
      );
    }
    if (projected.deliberationState) {
      metaParts.push(
        <span key="state" lang={projected.deliberationState.lang}>
          {projected.deliberationState.text}
        </span>,
      );
    }
    if (projected.electoralTermText) {
      metaParts.push(<span key="term">{projected.electoralTermText}</span>);
    }

    const meta =
      metaParts.length > 0
        ? metaParts.flatMap((part, index) =>
            index === 0 ? [part] : [" · ", part],
          )
        : undefined;

    return (
      <SourceShell
        language={language}
        messages={messages}
        languageHrefs={languageHrefs}
        back={back}
        eyebrow={copy.eyebrow}
        title={projected.title ?? copy.missingTitle}
        titleLang={projected.title ? "de" : undefined}
        meta={meta}
        anchors={anchors}
        sidebar={
          <ProceedingSidebar
            projected={projected}
            language={language}
            messages={messages}
          />
        }
      >
        {projected.parentMissing ? (
          <p className={styles.warnBanner}>{copy.parentMissing}</p>
        ) : null}

        <section
          className={styles.section}
          aria-labelledby="proceeding-covers-heading"
        >
          <h2 id="proceeding-covers-heading" className={styles.sectionHeading}>
            {copy.coversHeading}
          </h2>
          {projected.summary ? (
            <p className={styles.bodyText} lang="de">
              {projected.summary}
            </p>
          ) : null}
          <p className={styles.mutedText}>{copy.coversBody}</p>
          <p className={styles.dateNote}>
            {projected.evidenceAsOf
              ? format(copy.evidenceAsOf, { date: projected.evidenceAsOf })
              : copy.evidenceUndated}
          </p>
        </section>

        <hr className={styles.divider} />

        <section
          id="proceeding-timeline"
          className={styles.section}
          aria-labelledby="proceeding-timeline-heading"
        >
          <div className={styles.sectionHeadingRow}>
            <h2
              id="proceeding-timeline-heading"
              className={styles.sectionHeading}
            >
              {copy.stepsHeading}
            </h2>
            <p className={styles.mutedText}>{copy.stepsOrderNote}</p>
          </div>
          {projected.steps.length > 0 ? (
            <ol className={styles.timelineList}>
              {projected.steps.map((step) => (
                <li key={step.apiId} className={styles.timelineItem}>
                  <span className={styles.stepNumber} aria-hidden="true">
                    {step.number}
                  </span>
                  <div className={styles.stepBody}>
                    <p className={styles.mutedText}>
                      {step.date ? `${step.date} · ` : ""}
                      <span lang={step.institution.lang}>
                        {step.institution.text}
                      </span>
                    </p>
                    <h3 className={styles.stepHeading} lang={step.label.lang}>
                      {step.label.text}
                    </h3>
                    <p className={styles.bodyText} lang="de">
                      {step.title}
                    </p>
                    {step.text && step.text !== step.title ? (
                      <p className={styles.mutedText} lang="de">
                        {step.text}
                      </p>
                    ) : null}
                    <div className={styles.sectionListItem}>
                      <Link className={styles.actionLink} href={step.href}>
                        {copy.viewStep}
                        <ArrowRight className={styles.icon} />
                      </Link>
                      {step.document ? (
                        <Link
                          className={styles.actionLink}
                          href={step.document.href}
                        >
                          <span lang={step.document.type.lang}>
                            {step.document.type.text}
                          </span>{" "}
                          {step.document.number}
                          <ArrowRight className={styles.icon} />
                        </Link>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.mutedText}>{copy.stepsEmpty}</p>
          )}
        </section>

        <hr className={styles.divider} />

        <section
          id="proceeding-documents"
          className={styles.section}
          aria-labelledby="proceeding-documents-heading"
        >
          <div className={styles.sectionHeadingRow}>
            <h2
              id="proceeding-documents-heading"
              className={styles.sectionHeading}
            >
              {copy.documentsHeading}
            </h2>
            <p className={styles.mutedText}>
              {plural(
                language,
                projected.documents.length,
                copy.documentsCount,
              )}
            </p>
          </div>
          {projected.documents.length > 0 ? (
            <ul className={styles.documentList}>
              {projected.documents.map((doc) => (
                <li key={doc.referenceId} className={styles.documentItem}>
                  <h3 className={styles.sectionSubheading}>
                    {doc.number} ·{" "}
                    <span lang={doc.type.lang}>{doc.type.text}</span>
                  </h3>
                  <p className={styles.mutedText}>
                    {doc.date ? `${doc.date} · ` : ""}
                    <span lang={doc.institution.lang}>
                      {doc.institution.text}
                    </span>
                  </p>
                  <p className={styles.bodyText} lang="de">
                    {doc.title}
                  </p>
                  <Link className={styles.actionLink} href={doc.href}>
                    {copy.viewDocument}
                    <ArrowRight className={styles.icon} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.mutedText}>{copy.documentsEmpty}</p>
          )}
        </section>
      </SourceShell>
    );
  } finally {
    await prisma.$disconnect();
  }
}
