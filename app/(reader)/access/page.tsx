import type { Metadata } from "next";
import { headers } from "next/headers";
import { isLocale, type Locale } from "../../../src/i18n";
import { hasActiveReaderSession } from "../../../src/reader/access";
import { sanitizeAccessNext } from "../../../src/reader/access-policy";
import { AccessGate } from "./access-gate";
import { parseInitialAccessError } from "./access-state";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Klarantwort · Private preview",
  robots: { index: false, follow: false },
};

function single(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

export default async function AccessPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[];
    error?: string | string[];
    l?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const nextPath = sanitizeAccessNext(single(params.next));
  const initialError = parseInitialAccessError(single(params.error));
  const requestedLocale = single(params.l);
  const initialLocale: Locale = isLocale(requestedLocale)
    ? requestedLocale
    : "en";

  const hasActiveSession = await hasActiveReaderSession(await headers());

  return (
    <AccessGate
      nextPath={nextPath}
      initialError={initialError}
      initialLocale={initialLocale}
      hasActiveSession={hasActiveSession}
    />
  );
}
