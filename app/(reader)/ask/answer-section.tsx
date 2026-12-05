import type { ReactNode } from "react";
import { database } from "../../../src/db";
import type { AskMessages, Locale } from "../../../src/i18n";
import type { Dossier } from "../../../src/dip/explain/types";
import { generateSections, toSectionInputs } from "../../../src/reader/ask";
import { groupedAnswer } from "../../../src/reader/grouped";
import { sectionDocumentUrl } from "./dossier-item";
import { AnswerFailed } from "./answer-failed";
import { AnswerView } from "./answer-view";

type AnswerSectionProps = {
  question: string;
  language: Locale;
  dossiers: Dossier[];
  matched: number;
  messages: AskMessages;
  retryHref: string;
};

// The slow half of the page. It runs inside Suspense so the record has already
// flushed to the reader while the briefs generate. It opens its own client: the
// page closes the selection client before this boundary runs.
export async function AnswerSection({
  question,
  language,
  dossiers,
  matched,
  messages,
  retryHref,
}: AnswerSectionProps): Promise<ReactNode> {
  const prisma = database();
  try {
    const sections = await generateSections(prisma, {
      question,
      language,
      dossiers,
    });
    // The document view carries the processing status and the PDF link, so the
    // reader checks the same record the section reason describes.
    const documentUrls = Object.fromEntries(
      dossiers.map((dossier) => [dossier.apiId, sectionDocumentUrl(dossier)]),
    );
    return (
      <AnswerView
        answer={groupedAnswer(
          language,
          toSectionInputs(sections, language),
          matched,
        )}
        messages={messages}
        documentUrls={documentUrls}
        retryHref={retryHref}
      />
    );
  } catch (cause) {
    console.error("Answer generation failed", cause);
    return <AnswerFailed messages={messages} retryHref={retryHref} />;
  } finally {
    await prisma.$disconnect();
  }
}
