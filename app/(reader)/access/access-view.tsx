import Link from "next/link";
import { ThemeMenu } from "../_components/theme-menu";
import readerStyles from "../reader.module.css";
import styles from "./access.module.css";
import type { AccessController } from "./use-access";

export function AccessView({
  state,
  nextPath,
  hasActiveSession,
  paused,
  language,
  messages,
  theme,
  error,
  errorRole,
  inputRef,
  onCodeChange,
  onSubmit,
  onSignOut,
  onLanguageChange,
  onThemeChange,
}: AccessController) {
  const submitting = state.status === "submitting";
  const signingOut = state.status === "signing_out";
  const busy = submitting || signingOut;
  const statusCopy = submitting
    ? messages.submitting
    : signingOut
      ? messages.signingOut
      : "";

  return (
    <div className={readerStyles.page}>
      <header className={readerStyles.navShell}>
        <div className={`${readerStyles.container} ${readerStyles.nav}`}>
          <span className={readerStyles.brand}>Klarantwort</span>
          <div className={readerStyles.controls}>
            <div
              className={readerStyles.pillGroup}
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
          </div>
        </div>
      </header>

      <main id="top">
        <section className={styles.hero} aria-labelledby="access-title">
          <div className={readerStyles.container}>
            <div className={styles.card}>
              <p className={styles.eyebrow}>{messages.eyebrow}</p>
              <h1 id="access-title" className={styles.title}>
                {messages.title}
              </h1>
              <p className={styles.lede}>{messages.lede}</p>

              {hasActiveSession && !paused ? (
                <div className={styles.sessionBox} role="status">
                  <p className={styles.sessionText}>
                    {messages.signedInNotice}
                  </p>
                  <div className={styles.sessionActions}>
                    <Link className={styles.secondaryLink} href={nextPath}>
                      {messages.continueToApp}
                    </Link>
                    <form
                      method="POST"
                      action="/api/access"
                      onSubmit={onSignOut}
                    >
                      <input type="hidden" name="intent" value="signout" />
                      <button
                        className={styles.signOutButton}
                        type="submit"
                        disabled={busy}
                      >
                        {signingOut ? messages.signingOut : messages.signOut}
                      </button>
                    </form>
                  </div>
                </div>
              ) : null}

              <form
                className={styles.form}
                method="POST"
                action="/api/access"
                noValidate
                aria-busy={busy}
                onSubmit={onSubmit}
              >
                <input type="hidden" name="next" value={nextPath} />
                <label className={readerStyles.label} htmlFor="invite-code">
                  {messages.codeLabel}
                </label>
                <div className={readerStyles.askRow}>
                  <input
                    ref={inputRef}
                    className={readerStyles.input}
                    id="invite-code"
                    name="code"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={state.code}
                    placeholder={messages.codePlaceholder}
                    disabled={paused}
                    aria-invalid={
                      error && errorRole === "alert" ? "true" : undefined
                    }
                    aria-describedby={error ? "access-error" : undefined}
                    onChange={(event) => onCodeChange(event.target.value)}
                  />
                  <button
                    className={readerStyles.submit}
                    type="submit"
                    disabled={busy || paused}
                  >
                    {submitting ? messages.submitting : messages.submit}
                  </button>
                </div>

                <p
                  className={readerStyles.status}
                  role="status"
                  aria-live="polite"
                >
                  {statusCopy}
                </p>
                {error ? (
                  <p
                    id="access-error"
                    className={styles.error}
                    role={errorRole}
                  >
                    {error}
                  </p>
                ) : null}
              </form>

              <p className={styles.note}>{messages.publicSourcesNote}</p>
            </div>
          </div>
        </section>
      </main>

      <footer className={readerStyles.footer}>
        <div
          className={`${readerStyles.container} ${readerStyles.footerInner}`}
        >
          <p className={readerStyles.footerBrand}>Klarantwort</p>
          <p className={readerStyles.footerLine}>{messages.footer}</p>
        </div>
      </footer>
    </div>
  );
}
