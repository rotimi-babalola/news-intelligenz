import Link from "next/link";
import type { AskMessages, Locale } from "../../../src/i18n";
import styles from "../reader.module.css";

type AskViewProps = {
  language: Locale;
  question: string;
  hasProceeding: boolean;
  messages: AskMessages;
};

export function AskView({
  language,
  question,
  hasProceeding,
  messages,
}: AskViewProps) {
  return (
    <div className={styles.page} lang={language}>
      <header className={styles.navShell}>
        <div className={`${styles.container} ${styles.nav}`}>
          <Link className={styles.brand} href="/">
            Klarantwort
          </Link>
        </div>
      </header>

      <main className={`${styles.container} ${styles.stub}`}>
        <h1 className={styles.stubTitle}>{messages.title}</h1>
        <p className={styles.stubNote}>{messages.note}</p>

        {question ? (
          <>
            <p className={styles.stubLabel}>{messages.questionLabel}</p>
            <p className={styles.stubQuestion}>{question}</p>
          </>
        ) : (
          <p className={styles.stubMeta}>{messages.missing}</p>
        )}

        {hasProceeding ? (
          <p className={styles.stubMeta}>{messages.selected}</p>
        ) : null}

        <Link className={styles.backLink} href="/">
          {messages.back}
        </Link>
      </main>
    </div>
  );
}
