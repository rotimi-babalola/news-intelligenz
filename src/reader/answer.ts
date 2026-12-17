import type {
  AnswerConfidence,
  BriefLanguage,
  Claim,
  ProceedingBrief,
} from "../dip/explain/index";
import type { LocalizedLabel } from "./dip-labels";

export type ReaderCitation = {
  kind: "document" | "step";
  label: string;
  url: string;
  // Set only when the label contains stored German text.
  lang?: "de";
};

export type ReaderClaim = {
  text: string;
  citation: ReaderCitation;
};

// The reader answer is the generated brief in reading order: the direct
// answer, optional context, an optional timeline, and the limitation.
// Categories the brief left empty are absent rather than rendered empty.
export type ReaderAnswer = {
  language: BriefLanguage;
  status: AnswerConfidence;
  shortAnswer?: ReaderClaim[];
  context?: ReaderClaim[];
  timeline?: ReaderClaim[];
  // What the records say they cannot establish, kept apart from the answer.
  unresolved?: ReaderClaim[];
  // Requested facts the records do not state, as the generator named them.
  missing?: string[];
  limitation: string | null;
};

const labels: Record<
  BriefLanguage,
  {
    step: string;
    page: (
      documentType: string | undefined,
      page: number | undefined,
    ) => string;
  }
> = {
  en: {
    step: "Proceeding step",
    page: (documentType, page) =>
      documentType && page !== undefined
        ? `${documentType}, p. ${page}`
        : page === undefined
          ? "Document"
          : `Document, page ${page}`,
  },
  de: {
    step: "Verfahrensschritt",
    page: (documentType, page) =>
      documentType && page !== undefined
        ? `${documentType}, S. ${page}`
        : page === undefined
          ? "Dokument"
          : `Dokument, Seite ${page}`,
  },
};

function toReaderClaim(
  claim: Claim,
  language: BriefLanguage,
  stepLabels: Record<string, LocalizedLabel>,
  documentType: string | null,
  documentTypeLang?: "de",
): ReaderClaim {
  const label = labels[language];
  if (claim.citation.kind === "step") {
    const step = stepLabels[claim.citation.stepId];
    return {
      text: claim.text,
      citation: {
        kind: "step",
        // A step with no stored label or title must not produce an empty chip.
        label: step?.text || label.step,
        url: claim.citation.url,
        ...(step?.text && step.lang ? { lang: step.lang } : {}),
      },
    };
  }
  const hasDocumentType = Boolean(
    documentType && claim.citation.page !== undefined,
  );
  return {
    text: claim.text,
    citation: {
      kind: "document",
      label: label.page(documentType ?? undefined, claim.citation.page),
      url: claim.citation.url,
      ...(hasDocumentType && documentTypeLang
        ? { lang: documentTypeLang }
        : {}),
    },
  };
}

export function readerAnswer(
  brief: ProceedingBrief,
  stepLabels: Record<string, LocalizedLabel> = {},
  documentType: string | null = null,
  documentTypeLang?: "de",
): ReaderAnswer {
  const language = brief.language;
  // The generator may repeat the lead claim in matter or stage; show it once.
  const seen = new Set<string>();
  const toReaderClaims = (claims: Claim[]) =>
    claims.flatMap((claim) => {
      const key = `${claim.text}\u0000${claim.citation.url}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [
        toReaderClaim(
          claim,
          language,
          stepLabels,
          documentType,
          documentTypeLang,
        ),
      ];
    });
  const direct = [
    ...brief.claims.answer,
    ...brief.claims.matter,
    ...brief.claims.stage,
  ];
  const steps = brief.claims.steps;
  const timelineSteps =
    new Set(steps.map((claim) => claim.citation.stepId)).size > 1 ? steps : [];
  // Steps that cannot form a timeline stay in the answer: with no direct
  // answer they are the short answer, otherwise they are context.
  const looseSteps = timelineSteps.length ? [] : steps;
  const shortAnswer = toReaderClaims([
    ...direct,
    ...(direct.length ? [] : looseSteps),
  ]);
  // Unresolved reads first so a source repeated in documents or steps keeps its
  // place in the unknown block instead of being deduplicated into the context.
  const unresolved = toReaderClaims(brief.claims.unresolved);
  const context = toReaderClaims([
    ...brief.claims.documents,
    ...(direct.length ? looseSteps : []),
  ]);
  const timeline = toReaderClaims(timelineSteps);
  return {
    language,
    status: brief.answerConfidence,
    ...(shortAnswer.length ? { shortAnswer } : {}),
    ...(context.length ? { context } : {}),
    // Order only earns its place once there are at least two steps to read in
    // sequence.
    ...(timeline.length ? { timeline } : {}),
    ...(unresolved.length ? { unresolved } : {}),
    ...(brief.missing.length ? { missing: brief.missing } : {}),
    limitation: brief.qualification,
  };
}
