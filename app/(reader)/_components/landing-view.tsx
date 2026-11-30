import styles from "../reader.module.css";
import { Examples } from "./examples";
import { ProceedingPicker } from "./proceeding-picker";
import { QuestionForm } from "./question-form";
import type { LandingController } from "./use-landing";

export function LandingView({
  state,
  language,
  messages,
  error,
  recordNote,
  inputRef,
  onQuestionChange,
  onSubmit,
  onRetry,
  onExample,
  onLanguageChange,
  onPickerOpenChange,
  onChooseCandidate,
  onRestoreFocus,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}: LandingController) {
  const searching = state.status === "searching";
  const pickerOpen = state.status === "picker";
  const candidates = state.status === "picker" ? state.candidates : [];

  return (
    <div className={styles.page}>
      <header className={styles.navShell}>
        <div className={`${styles.container} ${styles.nav}`}>
          <a className={styles.brand} href="#top">
            Klarantwort
          </a>
          <div
            className={styles.lang}
            role="group"
            aria-label={messages.languageLabel}
          >
            <button
              type="button"
              aria-pressed={language === "en"}
              onClick={() => onLanguageChange("en")}
            >
              EN
            </button>
            <button
              type="button"
              aria-pressed={language === "de"}
              onClick={() => onLanguageChange("de")}
            >
              DE
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.container}>
            <h1 id="hero-title" className={styles.title}>
              {messages.title}
            </h1>
            <p className={styles.lede}>{messages.lede}</p>

            <QuestionForm
              messages={messages}
              question={state.question}
              searching={searching}
              error={error}
              inputRef={inputRef}
              onQuestionChange={onQuestionChange}
              onSubmit={onSubmit}
              onRetry={onRetry}
              onCompositionStart={onCompositionStart}
              onCompositionEnd={onCompositionEnd}
              onKeyDown={onKeyDown}
            />

            <Examples
              label={messages.examplesLabel}
              examples={messages.examples}
              onPick={onExample}
            />
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <p className={styles.footerBrand}>Klarantwort</p>
          <p className={styles.footerLine}>{messages.footer}</p>
        </div>
      </footer>

      <ProceedingPicker
        open={pickerOpen}
        question={state.question}
        candidates={candidates}
        language={language}
        messages={messages}
        recordNote={recordNote}
        onOpenChange={onPickerOpenChange}
        onChoose={onChooseCandidate}
        onRestoreFocus={onRestoreFocus}
      />
    </div>
  );
}
