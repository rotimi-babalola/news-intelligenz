import Link from "next/link";
import type { RefObject } from "react";
import { plural, type AskMessages, type Locale } from "../../../src/i18n";
import type { SwitchCandidate } from "../../../src/reader/follow-up";
import { ArrowUpRight } from "../../_components/icons";
import styles from "./ask.module.css";

type SwitchPromptProps = {
  candidate: SwitchCandidate;
  switchHref: string;
  pinnedCount: number;
  language: Locale;
  messages: AskMessages;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onDecline: () => void;
};

// Explicit choice gate before replacing the pinned proceeding(s). Names the
// candidate proceeding and its localized type, and waits for a user action.
export function SwitchPrompt({
  candidate,
  switchHref,
  pinnedCount,
  language,
  messages,
  headingRef,
  onDecline,
}: SwitchPromptProps) {
  const copy = messages.followUp.switchPrompt;
  const typeLabel = candidate.type ?? copy.typeFallback;

  return (
    <section
      className={styles.switchCard}
      aria-labelledby="switch-prompt-heading"
      role="region"
    >
      <h3
        id="switch-prompt-heading"
        ref={headingRef}
        tabIndex={-1}
        className={styles.switchHeading}
      >
        {copy.heading}
      </h3>
      <p className={styles.switchBody}>{copy.body}</p>
      <div className={styles.switchCandidate}>
        <p className={styles.switchCandidateTitle} lang="de">
          {candidate.title ?? candidate.apiId}
        </p>
        <p
          className={styles.switchCandidateType}
          lang={candidate.type ? candidate.typeLang : undefined}
        >
          {typeLabel}
        </p>
      </div>
      <div className={styles.switchActions}>
        <Link className={styles.switchAccept} href={switchHref}>
          {copy.accept}
          <ArrowUpRight className={styles.icon} />
        </Link>
        <button
          type="button"
          className={styles.switchDecline}
          onClick={onDecline}
        >
          {plural(language, pinnedCount, copy.decline)}
        </button>
      </div>
    </section>
  );
}
