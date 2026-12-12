import Link from "next/link";
import {
  format,
  plural,
  type Locale,
  type SourceMessages,
} from "../../../../../src/i18n";
import type { ProjectedSourceDocumentView } from "../../../../../src/reader/source-document";
import { ArrowRight } from "../../../../_components/icons";
import styles from "../../source.module.css";

export function DocumentSidebar({
  projected,
  language,
  messages,
}: {
  projected: ProjectedSourceDocumentView;
  language: Locale;
  messages: SourceMessages;
}) {
  const copy = messages.document;
  const textStatus =
    projected.status === "available"
      ? plural(language, projected.pageCount, copy.textStatusAvailable)
      : projected.status === "not-processed"
        ? copy.textStatusNotProcessed
        : projected.status === "metadata-only"
          ? copy.textStatusMetadataOnly
          : copy.textStatusPageMissing;

  return (
    <>
      <section className={styles.section} aria-labelledby="document-details">
        <h2 id="document-details" className={styles.sidebarHeading}>
          {copy.detailsHeading}
        </h2>
        <dl className={styles.metaList}>
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.numberLabel}</dt>
            <dd className={styles.metaValue}>{projected.documentNumber}</dd>
          </div>
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.typeLabel}</dt>
            <dd className={styles.metaValue} lang={projected.documentType.lang}>
              {projected.documentType.text}
            </dd>
          </div>
          {projected.formattedDate ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.dateLabel}</dt>
              <dd className={styles.metaValue}>{projected.formattedDate}</dd>
            </div>
          ) : null}
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.publisherLabel}</dt>
            <dd
              className={styles.metaValue}
              lang={language === "en" ? "de" : undefined}
            >
              {projected.publisherOfficial}
            </dd>
          </div>
          {projected.electoralTermNumber !== null ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.electoralTermLabel}</dt>
              <dd className={styles.metaValue}>
                {projected.electoralTermNumber}
              </dd>
            </div>
          ) : null}
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.pageLabel}</dt>
            <dd className={styles.metaValue}>
              {format(copy.metaPage, { page: projected.page })}
            </dd>
          </div>
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.textStatusLabel}</dt>
            <dd className={styles.metaValue}>{textStatus}</dd>
          </div>
        </dl>
      </section>

      <hr className={styles.divider} />

      <section
        className={styles.section}
        aria-labelledby="document-related-proceeding"
      >
        <h2 id="document-related-proceeding" className={styles.sidebarHeading}>
          {copy.relatedProceedingHeading}
        </h2>
        {projected.proceedingTitle ? (
          <p className={styles.mutedText} lang="de">
            {projected.proceedingTitle}
          </p>
        ) : null}
        <Link className={styles.actionLink} href={projected.proceedingHref}>
          {copy.viewProceeding}
          <ArrowRight className={styles.icon} />
        </Link>
      </section>

      <hr className={styles.divider} />

      <section
        className={styles.section}
        aria-labelledby="document-original-language"
      >
        <h2 id="document-original-language" className={styles.sidebarHeading}>
          {copy.originalLanguageHeading}
        </h2>
        <p className={styles.mutedText}>{messages.sourceLanguageNote}</p>
      </section>
    </>
  );
}
