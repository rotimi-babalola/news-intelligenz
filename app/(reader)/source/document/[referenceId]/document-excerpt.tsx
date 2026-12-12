import Link from "next/link";
import { format, type SourceMessages } from "../../../../../src/i18n";
import type { ProjectedSourceDocumentView } from "../../../../../src/reader/source-document";
import { ArrowLeft, ArrowRight } from "../../../../_components/icons";
import { ScrollArea } from "../../../_components/scroll-area";
import { PdfAction } from "../../_components/pdf-action";
import styles from "../../source.module.css";

type AvailableDocument = Extract<
  ProjectedSourceDocumentView,
  { status: "available" }
>;

export function DocumentExcerpt({
  projected,
  messages,
}: {
  projected: AvailableDocument;
  messages: SourceMessages;
}) {
  const copy = messages.document;
  const { page, pageCount } = projected;

  return (
    <>
      <section
        id="document-excerpt"
        className={styles.section}
        aria-labelledby="document-excerpt-heading"
      >
        <div className={styles.sectionHeadingRow}>
          <h2 id="document-excerpt-heading" className={styles.sectionHeading}>
            {copy.excerptHeading}
          </h2>
          <p className={styles.mutedText}>
            {format(copy.excerptMetaOf, { page, count: pageCount })}
          </p>
        </div>
        <article className={styles.excerptFrame}>
          {projected.section ? (
            <p className={styles.excerptSection}>
              <span lang="de">
                {projected.section.label} · {projected.section.title}
              </span>
              {" · "}
              {format(copy.sectionPages, {
                start: projected.section.startPage,
                end: projected.section.endPage,
              })}
            </p>
          ) : null}
          <ScrollArea
            key={`${projected.referenceId}-${page}`}
            label={copy.excerptHeading}
            moreLabel={copy.excerptMore}
            tone="surface"
            className={styles.excerptScroll}
          >
            <div className={styles.pageBlocks} lang="de">
              {projected.textBlocks.map((block, index) => (
                <p key={index} className={styles.pageText}>
                  {block}
                </p>
              ))}
            </div>
          </ScrollArea>
        </article>
        <p className={styles.mutedText}>{copy.excerptNotice}</p>
        <PdfAction
          href={projected.pdfHref}
          host={projected.pdfHost}
          label={format(copy.openPdfPage, { page })}
          messages={messages}
        />
        {pageCount > 1 ? (
          <nav aria-label={copy.paginationLabel} className={styles.pagination}>
            {projected.previousPageHref ? (
              <Link
                className={styles.actionLink}
                href={projected.previousPageHref}
              >
                <ArrowLeft className={styles.icon} />
                {copy.previousPage}
              </Link>
            ) : (
              <span />
            )}
            <span className={styles.mutedText}>
              {format(copy.pageOf, { page, count: pageCount })}
            </span>
            {projected.nextPageHref ? (
              <Link className={styles.actionLink} href={projected.nextPageHref}>
                {copy.nextPage}
                <ArrowRight className={styles.icon} />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </section>

      <hr className={styles.divider} />

      <section
        id="related-step"
        className={styles.section}
        aria-labelledby="related-step-heading"
      >
        <h2 id="related-step-heading" className={styles.sectionHeading}>
          {copy.relatedStepHeading}
        </h2>
        <p className={styles.mutedText}>{copy.relatedStepBody}</p>
        {projected.stepLabel ? (
          <p
            className={styles.sectionSubheading}
            lang={projected.stepLabel.lang}
          >
            {projected.stepLabel.text}
          </p>
        ) : null}
        {projected.stepTitle ? (
          <p className={styles.bodyText} lang="de">
            {projected.stepTitle}
          </p>
        ) : null}
        <Link className={styles.actionLink} href={projected.stepHref}>
          {copy.viewStep}
          <ArrowRight className={styles.icon} />
        </Link>
      </section>
    </>
  );
}
