import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import type { SectionReason } from "../../../src/reader/grouped";
import shell from "./ask.module.css";
import styles from "./ask-reading.module.css";
import { HomeLink } from "./home-link";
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

export type HeadingLevel = 3 | 4 | 5;

export const HEADING_TAG = {
  3: "h3",
  4: "h4",
  5: "h5",
  6: "h6",
} as const;

export type OutcomeAction =
  | { kind: "home" }
  | { kind: "link"; href: string }
  | { kind: "button"; onClick: () => void; disabled?: boolean };

type SectionPresentation = {
  outcome: {
    reason: OutcomeReason;
    action?: OutcomeAction;
  } | null;
  sectionBadge: BadgeKey | null;
  showsPagePartialBadge: boolean;
  hidesClaims: boolean;
};

// Every view decision derived from a section reason lives here so AnswerBody
// and AnswerSections stay free of per-reason switches.
export function presentationFor(
  reason: SectionReason,
  {
    documentUrl,
    retry,
    abstainHref = "/",
  }: {
    documentUrl?: string;
    retry?: OutcomeAction;
    abstainHref?: string;
  } = {},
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
        outcome: {
          reason,
          action:
            abstainHref === "/"
              ? { kind: "home" }
              : { kind: "link", href: abstainHref },
        },
        sectionBadge: null,
        showsPagePartialBadge: true,
        hidesClaims: true,
      };
    case "unprocessed_document":
      return {
        outcome: {
          reason,
          ...(documentUrl
            ? { action: { kind: "link" as const, href: documentUrl } }
            : {}),
        },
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
        outcome: { reason, ...(retry ? { action: retry } : {}) },
        sectionBadge: reason,
        showsPagePartialBadge: false,
        hidesClaims: false,
      };
  }
}

type OutcomeProps = {
  reason: OutcomeReason;
  messages: AskMessages;
  action?: OutcomeAction;
  // A section outcome under a proceeding or turn title sits deeper in the outline.
  headingLevel?: HeadingLevel;
};

export function Outcome({
  reason,
  messages,
  action,
  headingLevel = 3,
}: OutcomeProps) {
  const copy = messages.answer.outcomes[reason];
  const label = "action" in copy ? copy.action : undefined;
  const Heading = HEADING_TAG[headingLevel];

  return (
    <div className={styles.outcome}>
      <Heading className={styles.outcomeTitle}>{copy.heading}</Heading>
      <p className={styles.outcomeBody}>{copy.body}</p>
      {label && action ? (
        action.kind === "button" ? (
          <button
            type="button"
            className={styles.outcomeAction}
            onClick={action.onClick}
            disabled={action.disabled}
          >
            {label}
          </button>
        ) : action.kind === "home" ? (
          <HomeLink className={styles.outcomeAction}>
            {label}
            <ArrowUpRight className={shell.icon} />
          </HomeLink>
        ) : (
          <Link className={styles.outcomeAction} href={action.href}>
            {label}
            <ArrowUpRight className={shell.icon} />
          </Link>
        )
      ) : null}
    </div>
  );
}
