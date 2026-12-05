import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import type { SectionReason } from "../../../src/reader/reason";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { ArrowUpRight } from "../../_components/icons";

// The reasons that render a card instead of claims. `partial` and
// `missing_fact` are conveyed by the badge and the unknown block, not a card.
export type OutcomeReason =
  | "abstain"
  | "unprocessed_document"
  | "unknown_stage"
  | "generation_failed"
  | "provider_busy";

// The card a section reason renders, if any. Keeping the mapping here means the
// answer body does not grow a branch per reason.
export function outcomeFor(
  reason: SectionReason,
  { documentUrl, retryHref }: { documentUrl?: string; retryHref?: string },
): { reason: OutcomeReason; actionHref?: string } | null {
  switch (reason) {
    case "unprocessed_document":
      return { reason, actionHref: documentUrl };
    case "unknown_stage":
      return { reason };
    case "generation_failed":
    case "provider_busy":
      return { reason, actionHref: retryHref };
    default:
      return null;
  }
}

type OutcomeProps = {
  reason: OutcomeReason;
  messages: AskMessages;
  actionHref?: string;
  // A section outcome under a proceeding title sits one level deeper.
  headingLevel?: 3 | 4;
};

export function Outcome({
  reason,
  messages,
  actionHref,
  headingLevel = 3,
}: OutcomeProps) {
  const copy = messages.answer.outcomes[reason];
  const action = "action" in copy ? copy.action : undefined;
  const Heading = headingLevel === 4 ? "h4" : "h3";

  return (
    <div className={styles.outcome}>
      <Heading className={styles.outcomeTitle}>{copy.heading}</Heading>
      <p className={styles.outcomeBody}>{copy.body}</p>
      {actionHref && action ? (
        <Link className={styles.outcomeAction} href={actionHref}>
          {action}
          <ArrowUpRight className={shell.icon} />
        </Link>
      ) : null}
    </div>
  );
}
