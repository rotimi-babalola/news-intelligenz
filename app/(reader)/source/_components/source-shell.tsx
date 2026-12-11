import Link from "next/link";
import type { ReactNode } from "react";
import type { Locale, SourceMessages } from "../../../../src/i18n";
import type { SourceBackTarget } from "../../../../src/reader/source-context";
import { ArrowDown, ArrowLeft } from "../../../_components/icons";
import { ReaderTheme } from "../../_components/reader-theme";
import styles from "../source.module.css";

type AnchorItem = {
  href: string;
  label: string;
};

type SourceShellProps = {
  language: Locale;
  messages: SourceMessages;
  languageHrefs: Record<Locale, string>;
  back: SourceBackTarget;
  eyebrow: string;
  title: string;
  titleLang?: "de";
  subtitle?: string | null;
  subtitleLang?: "de";
  meta?: ReactNode;
  anchors?: AnchorItem[];
  sidebar: ReactNode;
  children: ReactNode;
};

export function SourceShell({
  language,
  messages,
  languageHrefs,
  back,
  eyebrow,
  title,
  titleLang,
  subtitle,
  subtitleLang,
  meta,
  anchors,
  sidebar,
  children,
}: SourceShellProps) {
  return (
    <div className={styles.page} lang={language}>
      <a className={styles.skip} href="#source-main">
        {messages.skipToMain}
      </a>
      <header className={styles.navShell}>
        <nav className={styles.nav} aria-label="Klarantwort">
          <Link className={styles.brand} href="/">
            Klarantwort
          </Link>
          <div className={styles.navControls}>
            <Link className={styles.askLink} href="/">
              {messages.askQuestion}
            </Link>
            <div
              className={styles.pillGroup}
              role="group"
              aria-label={messages.languageLabel}
            >
              {(["en", "de"] as const).map((option) => (
                <Link
                  key={option}
                  className={styles.pill}
                  href={languageHrefs[option]}
                  aria-current={option === language ? "true" : undefined}
                >
                  {option.toUpperCase()}
                </Link>
              ))}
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
        </nav>
      </header>

      <main id="source-main" className={styles.main} tabIndex={-1}>
        <header className={styles.headingBand}>
          <Link className={styles.backLink} href={back.href}>
            <ArrowLeft className={styles.icon} />
            {back.kind === "answer"
              ? messages.backToAnswer
              : messages.backToHome}
          </Link>
          <p className={styles.eyebrow}>{eyebrow}</p>
          <h1 className={styles.title} lang={titleLang}>
            {title}
          </h1>
          {subtitle ? (
            <p className={styles.subtitle} lang={subtitleLang}>
              {subtitle}
            </p>
          ) : null}
          {meta ? <p className={styles.meta}>{meta}</p> : null}
          {anchors?.length ? (
            <nav
              className={styles.anchors}
              aria-label={messages.pageSectionsLabel}
            >
              {anchors.map((anchor) => (
                <a
                  key={anchor.href}
                  className={styles.anchorLink}
                  href={anchor.href}
                >
                  {anchor.label}
                  <ArrowDown className={styles.icon} />
                </a>
              ))}
            </nav>
          ) : null}
        </header>

        <div className={styles.detailsGrid}>
          <div className={styles.primaryColumn}>{children}</div>
          <aside
            className={styles.sidebarColumn}
            aria-label={messages.sidebarLabel}
          >
            {sidebar}
          </aside>
        </div>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <p className={styles.footerPublic}>{messages.footerPublic}</p>
          <p className={styles.footerDisclaimer}>{messages.footerDisclaimer}</p>
        </div>
      </footer>
    </div>
  );
}
