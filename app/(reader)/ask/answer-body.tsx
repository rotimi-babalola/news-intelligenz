import type { AskMessages } from "../../../src/i18n";
import type { ReaderAnswer } from "../../../src/reader/answer";
import type { SectionReason } from "../../../src/reader/reason";
import styles from "./ask-reading.module.css";
import { ClaimCard } from "./claim-card";
import { Outcome, outcomeFor } from "./outcome";

type AnswerBodyProps = {
  answer: ReaderAnswer;
  reason: SectionReason;
  messages: AskMessages;
  // Where to check the original document when its text was not available.
  documentUrl?: string;
  // Reloads the page to generate this section again.
  retryHref?: string;
  grouped: boolean;
};

export function AnswerBody({
  answer,
  reason,
  messages,
  documentUrl,
  retryHref,
  grouped,
}: AnswerBodyProps) {
  const headingLevel = grouped ? 4 : 3;

  if (reason === "abstain")
    return (
      <>
        <Outcome
          reason="abstain"
          messages={messages}
          actionHref="#follow-up"
          headingLevel={headingLevel}
        />
        <Unknown
          answer={answer}
          reason={reason}
          messages={messages}
          startIndex={1}
          grouped={grouped}
        />
      </>
    );

  const claims = [
    ...(answer.shortAnswer ?? []),
    ...(answer.context ?? []),
    ...(answer.timeline ?? []),
  ];
  const outcome = outcomeFor(reason, { documentUrl, retryHref });

  return (
    <>
      {outcome ? (
        <Outcome
          reason={outcome.reason}
          messages={messages}
          actionHref={outcome.actionHref}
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
        reason={reason}
        messages={messages}
        startIndex={claims.length + 1}
        grouped={grouped}
      />
    </>
  );
}

function Unknown({
  answer,
  reason,
  messages,
  startIndex,
  grouped,
}: {
  answer: ReaderAnswer;
  reason: SectionReason;
  messages: AskMessages;
  startIndex: number;
  grouped: boolean;
}) {
  const Heading = grouped ? "h4" : "h3";
  const Subheading = grouped ? "h5" : "h4";
  const unresolved = answer.unresolved ?? [];
  const missing = answer.missing ?? [];
  // The record-level outcomes already state their own gap in the card above;
  // do not repeat the generic qualification underneath it.
  const showLimitation =
    answer.status !== "supported" &&
    reason !== "abstain" &&
    reason !== "unprocessed_document" &&
    reason !== "unknown_stage" &&
    reason !== "generation_failed" &&
    reason !== "provider_busy" &&
    missing.length === 0;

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
