import type { Metadata } from "next";
import { isLocale, messages, type Locale } from "../../../src/i18n";
import { AskView } from "./ask-view";

export const metadata: Metadata = {
  title: "Klarantwort",
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

// /ask carries one repeated `p` parameter per proceeding in the answer. A cold
// /ask?q=… has none and resolves the same capped set server-side.
function proceedingIds(value: string | string[] | undefined) {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.filter((item) => /^\d+$/.test(item));
}

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    p?: string | string[];
    l?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const question = single(params.q)?.trim() ?? "";
  const requested = single(params.l);
  const language: Locale = isLocale(requested) ? requested : "en";

  return (
    <AskView
      language={language}
      question={question}
      proceedingCount={proceedingIds(params.p).length}
      messages={messages[language].ask}
    />
  );
}
