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
  const hasProceeding = /^\d+$/.test(single(params.p) ?? "");
  const requested = single(params.l);
  const language: Locale = isLocale(requested) ? requested : "en";

  return (
    <AskView
      language={language}
      question={question}
      hasProceeding={hasProceeding}
      messages={messages[language].ask}
    />
  );
}
