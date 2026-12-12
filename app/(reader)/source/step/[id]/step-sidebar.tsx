import Link from "next/link";
import type { Locale, SourceMessages } from "../../../../../src/i18n";
import type { projectSourceStepView } from "../../../../../src/reader/source-views";
import { ArrowRight, ArrowUpRight } from "../../../../_components/icons";
import styles from "../../source.module.css";

type ProjectedStep = ReturnType<typeof projectSourceStepView>;

type StepSidebarProps = {
  projected: ProjectedStep;
  language: Locale;
  messages: SourceMessages;
};

export function StepSidebar({
  projected,
  language,
  messages,
}: StepSidebarProps) {
  const copy = messages.step;
  return (
    <>
      <section
        className={styles.section}
        aria-labelledby="step-details-heading"
      >
        <h2 id="step-details-heading" className={styles.sidebarHeading}>
          {copy.detailsHeading}
        </h2>
        <dl className={styles.metaList}>
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.typeLabel}</dt>
            <dd className={styles.metaValue} lang={projected.heading.lang}>
              {projected.heading.text}
            </dd>
          </div>
          {projected.formattedDate ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.dateLabel}</dt>
              <dd className={styles.metaValue}>{projected.formattedDate}</dd>
            </div>
          ) : null}
          <div className={styles.metaRow}>
            <dt className={styles.metaTerm}>{copy.institutionLabel}</dt>
            <dd
              className={styles.metaValue}
              lang={language === "en" ? "de" : undefined}
            >
              {projected.officialInstitution}
            </dd>
          </div>
          {projected.linkedDocument ? (
            <div className={styles.metaRow}>
              <dt className={styles.metaTerm}>{copy.documentLabel}</dt>
              <dd
                className={styles.metaValue}
                lang={language === "en" ? "de" : undefined}
              >
                {projected.linkedDocument.officialLabel}
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <hr className={styles.divider} />

      <section
        className={styles.section}
        aria-labelledby="related-proceeding-heading"
      >
        <h2
          id="related-proceeding-heading"
          className={styles.sectionSubheading}
        >
          {copy.relatedProceedingHeading}
        </h2>
        {projected.proceedingTitle ? (
          <p className={styles.bodyText} lang="de">
            {projected.proceedingTitle}
          </p>
        ) : null}
        <Link className={styles.actionLink} href={projected.proceedingHref}>
          {copy.viewProceeding}
          <ArrowRight className={styles.icon} />
        </Link>
      </section>

      <section
        className={styles.stoneCard}
        aria-labelledby="check-original-heading"
      >
        <h2 id="check-original-heading" className={styles.sectionSubheading}>
          {copy.checkOriginalHeading}
        </h2>
        <p className={styles.mutedText}>{copy.checkOriginalBody}</p>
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
        ) : (
          <p className={styles.mutedText}>{messages.noPdfLink}</p>
        )}
      </section>
    </>
  );
}
