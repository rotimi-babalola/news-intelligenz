import Link from "next/link";
import type { ReactNode } from "react";
import type { AskMessages, Locale } from "../../../src/i18n";
import { formatDate, plural } from "../../../src/i18n";
import type { DossierViewItem } from "../../../src/reader/dossier";
import { ScrollArea } from "../_components/scroll-area";
import styles from "./ask-reading.module.css";
import { InlineDisclosure } from "./inline-disclosure";

type DossierSectionProps = {
  items: DossierViewItem[];
  summary: ReactNode;
  language: Locale;
  messages: AskMessages;
};

export function DossierSection({
  items,
  summary,
  language,
  messages,
}: DossierSectionProps) {
  const totalSteps = items.reduce(
    (total, item) => total + item.steps.length,
    0,
  );

  return (
    <InlineDisclosure
      id="proceeding-section"
      title={
        items.length > 1 ? messages.record.sectionMany : messages.record.section
      }
      titleId="proceeding-heading"
      meta={plural(language, totalSteps, messages.record.steps)}
      summary={summary}
      expandLabel={plural(
        language,
        items.length,
        messages.record.showProceedings,
      )}
      collapseLabel={plural(
        language,
        items.length,
        messages.record.hideProceedings,
      )}
    >
      <div className={styles.dossiers}>
        {items.map((item) => (
          <DossierCard
            key={item.apiId}
            item={item}
            language={language}
            messages={messages}
          />
        ))}
      </div>
    </InlineDisclosure>
  );
}

function DossierCard({
  item,
  language,
  messages,
}: {
  item: DossierViewItem;
  language: Locale;
  messages: AskMessages;
}) {
  return (
    <article className={styles.dossier}>
      <h3 className={styles.dossierTitle} lang="de">
        {item.title ?? item.apiId}
      </h3>
      {language === "en" && item.title ? (
        <p className={styles.titleNote}>{messages.record.titleNote}</p>
      ) : null}

      <dl className={styles.facts}>
        {item.type ? (
          <div className={styles.fact}>
            <dt className={styles.factLabel}>{messages.record.typeLabel}</dt>
            <dd className={styles.factValue} lang={item.typeLang}>
              {item.type}
            </dd>
          </div>
        ) : null}
        <div className={styles.fact}>
          <dt className={styles.factLabel}>{messages.record.stageLabel}</dt>
          <dd className={styles.factValue} lang={item.stageLang}>
            {item.stage ?? messages.record.stageUnknown}
          </dd>
        </div>
        {item.lastActivity ? (
          <div className={styles.fact}>
            <dt className={styles.factLabel}>
              {messages.record.lastActivityLabel}
            </dt>
            <dd className={styles.factValue}>
              {formatDate(item.lastActivity, language)}
            </dd>
          </div>
        ) : null}
      </dl>

      <Link className={styles.recordLink} href={item.sourceUrl}>
        {messages.record.sourceLink}
      </Link>

      <h4 className={styles.timelineHeading}>
        {messages.record.timelineHeading}
        <span className={styles.timelineCount}>
          {plural(language, item.steps.length, messages.record.steps)}
        </span>
      </h4>
      {item.steps.length ? (
        <ScrollArea
          label={messages.record.timelineHeading}
          moreLabel={messages.record.more}
          tone="card"
          className={styles.timelineScroll}
        >
          <ol className={styles.timeline}>
            {item.steps.map((step, index) => (
              <li key={step.apiId} className={styles.step}>
                <span className={styles.stepNumber} aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div className={styles.stepBody}>
                  {step.date ? (
                    <p className={styles.stepDate}>
                      {formatDate(step.date, language)}
                    </p>
                  ) : null}
                  <p className={styles.stepTitle} lang={step.labelLang}>
                    {step.label || step.title}
                  </p>
                  <Link
                    className={styles.stepLink}
                    href={step.url}
                    aria-label={`${messages.record.stepLink}: ${step.label || step.title}`}
                  >
                    {messages.record.stepLink}
                  </Link>
                </div>
              </li>
            ))}
          </ol>
        </ScrollArea>
      ) : (
        <p className={styles.empty}>{messages.record.emptyTimeline}</p>
      )}
    </article>
  );
}
