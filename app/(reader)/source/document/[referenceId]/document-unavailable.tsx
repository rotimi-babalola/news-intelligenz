import Link from "next/link";
import {
  format,
  plural,
  type Locale,
  type SourceMessages,
} from "../../../../../src/i18n";
import type { ProjectedSourceDocumentView } from "../../../../../src/reader/source-document";
import { ArrowRight } from "../../../../_components/icons";
import { PdfAction } from "../../_components/pdf-action";
import styles from "../../source.module.css";

type UnavailableDocument = Exclude<
  ProjectedSourceDocumentView,
  { status: "available" }
>;

export function DocumentUnavailable({
  projected,
  language,
  messages,
}: {
  projected: UnavailableDocument;
  language: Locale;
  messages: SourceMessages;
}) {
  const copy = messages.document;
  const heading =
    projected.status === "page-missing"
      ? format(copy.unavailablePageMissingHeading, { page: projected.page })
      : projected.status === "metadata-only"
        ? copy.unavailableMetadataHeading
        : projected.reasonKind === "stale"
          ? copy.unavailableStaleHeading
          : copy.unavailableNotProcessedHeading;

  const reason =
    projected.status === "page-missing"
      ? format(plural(language, projected.pageCount, copy.pageMissingBody), {
          page: projected.page,
        })
      : copy.reasons[projected.reasonKind];

  return (
    <>
      <section
        className={styles.unavailableCard}
        aria-labelledby="unavailable-heading"
      >
        <h2 id="unavailable-heading" className={styles.unavailableHeading}>
          {heading}
        </h2>
        <p className={styles.bodyText}>{reason}</p>
        <PdfAction
          href={projected.pdfHref}
          host={projected.pdfHost}
          label={format(copy.openPdfPage, { page: projected.page })}
          messages={messages}
        />
      </section>

      <section
        className={styles.section}
        aria-labelledby="unavailable-meaning-heading"
      >
        <h2 id="unavailable-meaning-heading" className={styles.sectionHeading}>
          {copy.meaningHeading}
        </h2>
        <p className={styles.bodyText}>
          {projected.pdfHref ? copy.meaningBody : copy.meaningBodyNoPdf}
        </p>
      </section>

      <hr className={styles.divider} />

      <section
        className={styles.section}
        aria-labelledby="unavailable-other-ways"
      >
        <h2 id="unavailable-other-ways" className={styles.sectionHeading}>
          {copy.otherWaysHeading}
        </h2>
        <div className={styles.sectionList}>
          <Link className={styles.actionLink} href={projected.stepHref}>
            {copy.viewStep}
            <ArrowRight className={styles.icon} />
          </Link>
          <Link className={styles.actionLink} href={projected.proceedingHref}>
            {copy.viewProceeding}
            <ArrowRight className={styles.icon} />
          </Link>
        </div>
      </section>
    </>
  );
}
