import type { AskMessages } from "../../../src/i18n";
import type { ReaderClaim } from "../../../src/reader/answer";
import styles from "./ask-reading.module.css";

type ClaimCardProps = {
  claim: ReaderClaim;
  messages: AskMessages;
};

// One claim, one citation.
export function ClaimCard({ claim, messages }: ClaimCardProps) {
  return (
    <div className={styles.claim}>
      <p className={styles.claimText}>{claim.text}</p>
      <a
        className={styles.cite}
        href={claim.citation.url}
        aria-label={`${messages.answer.sourceLabel}: ${claim.citation.label}`}
      >
        <span className={styles.citeLabel} lang={claim.citation.lang}>
          {claim.citation.label}
        </span>
      </a>
    </div>
  );
}
