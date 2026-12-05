import type { AskMessages } from "../../../src/i18n";
import type { ReaderClaim } from "../../../src/reader/answer";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { ArrowUpRight } from "../../_components/icons";

type ClaimCardProps = {
  claim: ReaderClaim;
  index: number;
  messages: AskMessages;
};

// One claim, one citation. The number is the claim's place on the page, so a
// source label can stay short ("Motion, p. 2").
export function ClaimCard({ claim, index, messages }: ClaimCardProps) {
  return (
    <div className={styles.claim}>
      <p className={styles.claimText}>{claim.text}</p>
      <a
        className={styles.cite}
        href={claim.citation.url}
        aria-label={`${messages.answer.sourceLabel}: ${claim.citation.label}`}
      >
        <span className={styles.citeLabel} lang={claim.citation.lang}>
          <span className={styles.citeIndex} aria-hidden="true">
            {index} ·{" "}
          </span>
          {claim.citation.label}
        </span>
        <ArrowUpRight className={shell.icon} />
      </a>
    </div>
  );
}
