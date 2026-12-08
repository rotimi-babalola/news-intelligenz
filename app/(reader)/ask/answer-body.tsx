import type { AskMessages } from "../../../src/i18n";
import type { ReaderAnswer } from "../../../src/reader/answer";
import type { SectionReason } from "../../../src/reader/grouped";
import styles from "./ask-reading.module.css";
import { ClaimCard } from "./claim-card";
import { Outcome, presentationFor, type HeadingLevel } from "./outcome";

type AnswerBodyProps = {
  answer: ReaderAnswer;
  reason: SectionReason;
  messages: AskMessages;
  // Where to check the original document when its text was not available.
  documentUrl?: string;
  // Reloads the page to generate this section again.
  retryHref?: string;
  // In-place retry callback for client-rendered follow-up turns.
  onRetry?: () => void;
  retryDisabled?: boolean;
  abstainHref?: string;
  headingLevel: HeadingLevel;
};

export function AnswerBody({
  answer,
  reason,
  messages,
  documentUrl,
  retryHref,
  onRetry,
  retryDisabled = false,
  abstainHref,
  headingLevel,
}: AnswerBodyProps) {
  const { outcome, hidesClaims } = presentationFor(reason, {
    documentUrl,
    retryHref,
    abstainHref,
  });
  const claims = hidesClaims
    ? []
    : [
        ...(answer.shortAnswer ?? []),
        ...(answer.context ?? []),
        ...(answer.timeline ?? []),
      ];

  return (
    <>
      {outcome ? (
        <Outcome
          reason={outcome.reason}
          messages={messages}
          actionHref={outcome.actionHref}
          onAction={outcome.retryable ? onRetry : undefined}
          actionDisabled={retryDisabled}
          headingLevel={headingLevel}
        />
      ) : null}

      {claims.length ? (
        <div className={styles.claims}>
          {claims.map((claim, index) => (
            <ClaimCard
              key={`${claim.citation.url}-${index}`}
              claim={claim}
              index={index + 1}
              messages={messages}
            />
          ))}
        </div>
      ) : null}

      <Unknown
        answer={answer}
        allowLimitation={!outcome}
        messages={messages}
        startIndex={claims.length + 1}
        headingLevel={headingLevel}
      />
    </>
  );
}

function Unknown({
  answer,
  allowLimitation,
  messages,
  startIndex,
  headingLevel,
}: {
  answer: ReaderAnswer;
  allowLimitation: boolean;
  messages: AskMessages;
  startIndex: number;
  headingLevel: HeadingLevel;
}) {
  const Heading = headingLevel === 5 ? "h5" : headingLevel === 4 ? "h4" : "h3";
  const Subheading =
    headingLevel === 5 ? "h6" : headingLevel === 4 ? "h5" : "h4";
  const unresolved = answer.unresolved ?? [];
  const missing = answer.missing ?? [];
  // Record-level outcomes already state their own gap in the card above;
  // do not repeat the generic qualification underneath it.
  const showLimitation =
    allowLimitation && answer.status !== "supported" && missing.length === 0;

  if (
    !missing.length &&
    !unresolved.length &&
    !(showLimitation && answer.limitation)
  )
    return null;

  return (
    <div className={styles.unknown}>
      <Heading className={styles.unknownEyebrow}>
        {messages.answer.unknownHeading}
      </Heading>
      {showLimitation && answer.limitation ? (
        <p className={styles.unknownBody}>{answer.limitation}</p>
      ) : null}
      {missing.length ? (
        <>
          <Subheading className={styles.unknownListTitle}>
            {messages.answer.missingHeading}
          </Subheading>
          <ul className={styles.missingList}>
            {missing.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </>
      ) : null}
      {unresolved.length ? (
        <>
          <Subheading className={styles.unknownListTitle}>
            {messages.answer.unresolvedHeading}
          </Subheading>
          <div className={styles.claims}>
            {unresolved.map((claim, index) => (
              <ClaimCard
                key={`${claim.citation.url}-${index}`}
                claim={claim}
                index={startIndex + index}
                messages={messages}
              />
            ))}
          </div>
        </>
      ) : null}
      <p className={styles.caveat}>{messages.answer.unknownCaveat}</p>
    </div>
  );
}
