import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { database } from "../../../../../src/db";
import { getSourceDocumentOutline } from "../../../../../src/dip/documents/source";
import {
  getSourceStep,
  sourceStepUrl,
} from "../../../../../src/dip/proceedings/source";
import { format, messages as catalog } from "../../../../../src/i18n";
import {
  buildSourceLanguageHrefs,
  parseSourceReturnContext,
  type SourceQueryParams,
} from "../../../../../src/reader/source-context";
import { projectSourceStepView } from "../../../../../src/reader/source-views";
import { ArrowRight, ArrowUpRight } from "../../../../_components/icons";
import { SourceShell } from "../../_components/source-shell";
import styles from "../../source.module.css";
import { StepSidebar } from "./step-sidebar";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function SourceStepPage({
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
  const copy = messages.step;

  const prisma = database();
  try {
    const view = await getSourceStep(prisma, id);
    if (!view) notFound();
    const sections = view.step.document
      ? await getSourceDocumentOutline(
          prisma,
          view.step.document.referenceId,
          view.step.apiId,
        )
      : [];
    const projected = projectSourceStepView(view, sections, language, context);
    const languageHrefs = buildSourceLanguageHrefs(sourceStepUrl(id), context);

    const anchors = [
      { href: "#step-passage", label: copy.anchorPassage },
      ...(projected.linkedDocument
        ? [{ href: "#linked-document", label: copy.anchorDocument }]
        : []),
    ];

    const meta = (
      <>
        {projected.formattedDate ? `${projected.formattedDate} · ` : ""}
        <span lang={projected.institutionMeta.lang}>
          {projected.institutionMeta.text}
        </span>
        {projected.electoralTermText ? ` · ${projected.electoralTermText}` : ""}
      </>
    );

    return (
      <SourceShell
        language={language}
        messages={messages}
        languageHrefs={languageHrefs}
        back={back}
        eyebrow={copy.eyebrow}
        title={projected.heading.text}
        titleLang={projected.heading.lang}
        subtitle={projected.subtitle}
        subtitleLang="de"
        meta={meta}
        anchors={anchors}
        sidebar={
          <StepSidebar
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
          id="step-passage"
          className={styles.section}
          aria-labelledby="step-passage-heading"
        >
          <h2 id="step-passage-heading" className={styles.sectionHeading}>
            {copy.passageHeading}
          </h2>
          <p className={styles.mutedText}>{copy.passageLead}</p>
          <div className={styles.passageBox}>
            {projected.linkedDocument ? (
              <p className={styles.passageLabel}>
                {format(copy.passageDocumentLabel, {
                  number: projected.linkedDocument.number,
                })}
              </p>
            ) : null}
            {projected.stepText ? (
              <p className={styles.passageQuote} lang="de">
                {projected.stepText}
              </p>
            ) : (
              <>
                <p className={styles.passageQuote} lang="de">
                  {projected.stepTitle}
                </p>
                <p className={styles.mutedText}>{copy.passageMissing}</p>
              </>
            )}
            {projected.linkedDocument?.pdfHref ? (
              <a
                className={styles.actionLink}
                href={projected.linkedDocument.pdfHref}
                target="_blank"
                rel="noreferrer"
              >
                {copy.openPdf}
                <ArrowUpRight className={styles.icon} />
              </a>
            ) : null}
          </div>
          <p className={styles.mutedText}>{messages.sourceLanguageNote}</p>
        </section>

        <hr className={styles.divider} />

        <section
          className={styles.section}
          aria-labelledby="step-context-heading"
        >
          <h2 id="step-context-heading" className={styles.sectionHeading}>
            {copy.aboutHeading}
          </h2>
          <p className={styles.bodyText}>{copy.aboutBody}</p>
        </section>

        <hr className={styles.divider} />

        <section
          id="linked-document"
          className={styles.section}
          aria-labelledby="linked-document-heading"
        >
          <h2 id="linked-document-heading" className={styles.sectionHeading}>
            {copy.linkedDocumentHeading}
          </h2>
          {projected.linkedDocument ? (
            <>
              <p className={styles.sectionSubheading}>
                {projected.linkedDocument.number} ·{" "}
                <span lang={projected.linkedDocument.type.lang}>
                  {projected.linkedDocument.type.text}
                </span>
              </p>
              <p className={styles.bodyText} lang="de">
                {projected.linkedDocument.title}
              </p>
              <Link
                className={styles.actionLink}
                href={projected.linkedDocument.href}
              >
                {copy.viewDocument}
                <ArrowRight className={styles.icon} />
              </Link>
              {projected.linkedDocument.sections.length > 0 ? (
                <div className={styles.section}>
                  <h3 className={styles.sectionSubheading}>
                    {copy.sectionsHeading}
                  </h3>
                  <ul className={styles.sectionList}>
                    {projected.linkedDocument.sections.map((section) => (
                      <li
                        key={`${section.startPage}-${section.endPage}-${section.label}`}
                        className={styles.sectionListItem}
                      >
                        <Link
                          className={styles.actionLink}
                          href={section.href}
                          lang="de"
                        >
                          {section.label} · {section.title}
                        </Link>
                        <span className={styles.mutedText}>
                          (
                          {format(copy.sectionPages, {
                            start: section.startPage,
                            end: section.endPage,
                          })}
                          )
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <p className={styles.mutedText}>{copy.linkedDocumentMissing}</p>
          )}
        </section>
      </SourceShell>
    );
  } finally {
    await prisma.$disconnect();
  }
}
