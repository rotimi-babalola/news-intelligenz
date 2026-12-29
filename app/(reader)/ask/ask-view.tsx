import Link from "next/link";
import type { ReactNode } from "react";
import type { AskMessages, CountMessages, Locale } from "../../../src/i18n";
import type { PersonalDailyQuota } from "../../../src/reader/access";
import { DailyQuotaCounter } from "../_components/daily-quota-counter";
import styles from "./ask.module.css";
import { HomeLink } from "./home-link";
import { ReaderTheme } from "../_components/reader-theme";

type AskViewProps = {
  language: Locale;
  messages: AskMessages;
  // The real page links to the same question in the other answer language.
  // Fixtures have no second copy, so they render the current language only.
  languageHrefs?: Record<Locale, string>;
  // Present when the page has an 02 section to jump to.
  skipHref?: string;
  quota?: PersonalDailyQuota | null;
  quotaRemainingMessages?: CountMessages;
  children: ReactNode;
};

export function AskView({
  language,
  messages,
  languageHrefs,
  skipHref,
  quota = null,
  quotaRemainingMessages,
  children,
}: AskViewProps) {
  return (
    <div className={styles.page} lang={language}>
      {skipHref ? (
        <a className={styles.skip} href={skipHref}>
          {messages.skipToAnswer}
        </a>
      ) : null}
      <header className={styles.navShell}>
        <div className={`${styles.container} ${styles.nav}`}>
          <HomeLink className={styles.brand}>Klarantwort</HomeLink>
          <div className={styles.controls}>
            <div
              className={styles.pillGroup}
              role="group"
              aria-label={messages.languageLabel}
            >
              {(["en", "de"] as const).map((option) =>
                languageHrefs ? (
                  <Link
                    key={option}
                    className={styles.pill}
                    href={languageHrefs[option]}
                    aria-current={option === language ? "true" : undefined}
                  >
                    {option.toUpperCase()}
                  </Link>
                ) : (
                  <span
                    key={option}
                    className={`${styles.pill} ${
                      option === language ? styles.pillActive : ""
                    }`}
                    aria-current={option === language ? "true" : undefined}
                  >
                    {option.toUpperCase()}
                  </span>
                ),
              )}
            </div>
            <ReaderTheme
              label={messages.themeLabel}
              labels={{
                system: messages.themeSystem,
                light: messages.themeLight,
                dark: messages.themeDark,
              }}
            />
          </div>
        </div>
      </header>

      <main className={`${styles.container} ${styles.main}`}>
        {quota && quotaRemainingMessages ? (
          <DailyQuotaCounter
            initialQuota={quota}
            language={language}
            remainingMessages={quotaRemainingMessages}
            className={styles.quota}
          />
        ) : null}
        {children}
      </main>

      <footer className={styles.footer}>
        <div className={styles.container}>
          <p className={styles.footerBrand}>Klarantwort</p>
          <p className={styles.footerCopy}>{messages.footer}</p>
        </div>
      </footer>
    </div>
  );
}
