import type { Locale, SourceMessages } from "../../../../../src/i18n";
import type { projectSourceProceedingView } from "../../../../../src/reader/source-views";
import { PdfAction } from "../../_components/pdf-action";
import styles from "../../source.module.css";

type ProjectedProceeding = ReturnType<typeof projectSourceProceedingView>;

export function ProceedingSidebar({
  projected,
  language,
  messages,
}: {
  projected: ProjectedProceeding;
  language: Locale;
  messages: SourceMessages;
}) {
  const copy = messages.proceeding;

  return (
    <>
      <section className={styles.section} aria-labelledby="record-details">
        <h2 id="record-details" className={styles.sidebarHeading}>
          {copy.detailsHeading}
        </h2>
        <dl className={styles.metaList}>
          {projected.type ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.typeLabel}</dt>
              <dd className={styles.metaValue} lang={projected.type.lang}>
                {projected.type.text}
              </dd>
            </div>
          ) : null}
          {projected.deliberationState ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.statusLabel}</dt>
              <dd
                className={styles.metaValue}
                lang={projected.deliberationState.lang}
              >
                {projected.deliberationState.text}
              </dd>
            </div>
          ) : null}
          {projected.electoralTermNumber !== null ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.electoralTermLabel}</dt>
              <dd className={styles.metaValue}>
                {projected.electoralTermNumber}
              </dd>
            </div>
          ) : null}
          {projected.institutions.length > 0 ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.institutionsLabel}</dt>
              <dd
                className={styles.metaValue}
                lang={language === "en" ? "de" : undefined}
              >
                {projected.institutions.join(", ")}
              </dd>
            </div>
          ) : null}
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.stepsCountLabel}</dt>
            <dd className={styles.metaValue}>{projected.steps.length}</dd>
          </div>
        </dl>
      </section>

      <hr className={styles.divider} />

      <section
        className={styles.stoneCard}
        aria-labelledby="proceeding-originals"
      >
        <h2 id="proceeding-originals" className={styles.sidebarHeading}>
          {copy.originalsHeading}
        </h2>
        <p className={styles.mutedText}>{copy.originalsBody}</p>
        <PdfAction
          href={projected.latestPdfHref}
          host={projected.latestPdfHost}
          label={copy.openLatestPdf}
          messages={messages}
          emptyClassName={styles.captionText}
        />
      </section>

      <hr className={styles.divider} />

      <section className={styles.section} aria-labelledby="proceeding-scope">
        <h2 id="proceeding-scope" className={styles.sidebarHeading}>
          {copy.scopeHeading}
        </h2>
        <p className={styles.mutedText}>{copy.scopeBody}</p>
        <p className={styles.mutedText}>{messages.sourceLanguageNote}</p>
      </section>
    </>
  );
}
