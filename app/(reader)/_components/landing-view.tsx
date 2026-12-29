import type { PersonalDailyQuota } from "../../../src/reader/access";
import styles from "../reader.module.css";
import { AiDisclaimer } from "./ai-disclaimer";
import { DailyQuotaCounter } from "./daily-quota-counter";
import { Examples } from "./examples";
import { QuestionForm } from "./question-form";
import { ThemeMenu } from "./theme-menu";
import { TurnstileWidget } from "./turnstile-widget";
import {
  isBusy,
  isNavigating,
  isSearching,
  isVerifying,
} from "./landing-state";
import type { LandingController } from "./use-landing";

export function LandingView({
  state,
  language,
  messages,
  quotaMessages,
  disclaimer,
  theme,
  notice,
  submitDisabled,
  verificationWidget,
  showSignOut,
  paused,
  initialQuota = null,
  inputRef,
  onQuestionChange,
  onSubmit,
  onExample,
  onLanguageChange,
  onThemeChange,
  onCompositionStart,
  onCompositionEnd,
  onKeyDown,
}: LandingController & {
  showSignOut: boolean;
  paused: boolean;
  initialQuota?: PersonalDailyQuota | null;
}) {
  const busy = isBusy(state);
  const verifying = isVerifying(state);
  const searching = isSearching(state);
  const navigating = isNavigating(state);

  return (
    <div className={styles.page}>
      <header className={styles.navShell}>
        <div className={`${styles.container} ${styles.nav}`}>
          <a className={styles.brand} href="#top">
            Klarantwort
          </a>
          <div className={styles.controls}>
            <div
              className={styles.pillGroup}
              data-pill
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
            <ThemeMenu
              theme={theme}
              label={messages.themeLabel}
              labels={{
                system: messages.themeSystem,
                light: messages.themeLight,
                dark: messages.themeDark,
              }}
              onChange={onThemeChange}
            />
            {showSignOut ? (
              <form method="POST" action="/api/access">
                <input type="hidden" name="intent" value="signout" />
                <button className={styles.signOutButton} type="submit">
                  {messages.signOut}
                </button>
              </form>
            ) : null}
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
              busy={busy}
              verifying={verifying}
              searching={searching}
              navigating={navigating}
              submitDisabled={submitDisabled}
              notice={notice}
              turnstileSlot={
                verificationWidget ? (
                  <TurnstileWidget
                    className={styles.turnstileWrap}
                    siteKey={verificationWidget.siteKey}
                    action={verificationWidget.action}
                    language={language}
                    theme={theme}
                    appearance="interaction-only"
                    resetCount={verificationWidget.resetCount}
                    onToken={verificationWidget.onToken}
                    onExpired={verificationWidget.onExpired}
                    onError={verificationWidget.onError}
                    onBeforeInteractive={verificationWidget.onBeforeInteractive}
                  />
                ) : null
              }
              quotaSlot={
                paused ? null : (
                  <DailyQuotaCounter
                    initialQuota={initialQuota}
                    language={language}
                    remainingMessages={quotaMessages.remaining}
                    className={styles.quota}
                  />
                )
              }
              paused={paused}
              inputRef={inputRef}
              onQuestionChange={onQuestionChange}
              onSubmit={onSubmit}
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

      <AiDisclaimer language={language} messages={disclaimer} />
    </div>
  );
}
