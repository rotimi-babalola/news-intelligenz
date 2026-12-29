import type {
  AskMessages,
  Locale,
  VerificationMessages,
} from "../../../src/i18n";
import styles from "./verification.module.css";
import { QuestionBlock } from "./question-block";
import { AskVerificationClient } from "./verification-client";

export function AskVerificationInterstitial({
  question,
  questionLanguage,
  language,
  askMessages,
  verificationMessages,
  copyHref,
  siteKey,
  action,
}: {
  question: string;
  questionLanguage: Locale;
  language: Locale;
  askMessages: AskMessages;
  verificationMessages: VerificationMessages;
  copyHref: string;
  siteKey: string;
  action: string;
}) {
  return (
    <>
      <QuestionBlock
        question={question}
        questionLanguage={questionLanguage}
        language={language}
        messages={askMessages}
        copyHref={copyHref}
      />
      <section className={styles.verifyCard} aria-labelledby="verify-heading">
        <p className={styles.verifyEyebrow}>{verificationMessages.eyebrow}</p>
        <h2 id="verify-heading" className={styles.verifyHeading}>
          {verificationMessages.heading}
        </h2>
        <p className={styles.verifyBody}>{verificationMessages.body}</p>
        <AskVerificationClient
          siteKey={siteKey}
          action={action}
          language={language}
          messages={verificationMessages}
        />
        <noscript>
          <p className={styles.verifyNoJs} role="status">
            {verificationMessages.noJs}
          </p>
        </noscript>
      </section>
    </>
  );
}
