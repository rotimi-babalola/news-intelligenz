import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import type { SectionReason } from "../../../src/reader/grouped";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { ArrowUpRight } from "../../_components/icons";

// The reasons that render a card instead of claims. `partial` and
// `missing_fact` are conveyed by the badge and the unknown block, not a card.
type OutcomeReason =
  | "abstain"
  | "unprocessed_document"
  | "unknown_stage"
  | "generation_failed"
  | "provider_busy";

type BadgeKey = keyof AskMessages["answer"]["badges"];

type SectionPresentation = {
  outcome: { reason: OutcomeReason; actionHref?: string } | null;
  sectionBadge: BadgeKey | null;
  showsPagePartialBadge: boolean;
  hidesClaims: boolean;
};

// Every view decision derived from a section reason lives here so AnswerBody
// and AnswerView stay free of per-reason switches.
export function presentationFor(
  reason: SectionReason,
  { documentUrl, retryHref }: { documentUrl?: string; retryHref?: string } = {},
): SectionPresentation {
  switch (reason) {
    case "answered":
      return {
        outcome: null,
        sectionBadge: null,
        showsPagePartialBadge: true,
        hidesClaims: false,
      };
    case "partial":
    case "missing_fact":
      return {
        outcome: null,
        sectionBadge: reason,
        showsPagePartialBadge: true,
        hidesClaims: false,
      };
    case "abstain":
      return {
        outcome: { reason, actionHref: "#follow-up" },
        sectionBadge: null,
        showsPagePartialBadge: true,
        hidesClaims: true,
      };
    case "unprocessed_document":
      return {
        outcome: { reason, actionHref: documentUrl },
        sectionBadge: reason,
        showsPagePartialBadge: true,
        hidesClaims: false,
      };
    case "unknown_stage":
      return {
        outcome: { reason },
        sectionBadge: reason,
        showsPagePartialBadge: true,
        hidesClaims: false,
      };
    case "generation_failed":
    case "provider_busy":
      return {
        outcome: { reason, actionHref: retryHref },
        sectionBadge: reason,
        showsPagePartialBadge: false,
        hidesClaims: false,
      };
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
