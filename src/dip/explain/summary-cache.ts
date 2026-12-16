import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { createSingleFlight } from "../../in-flight";
import { SUMMARY_ASSEMBLY_VERSION } from "../constants";
import { findReaderSummary, saveReaderSummary } from "../db/index";
import type { BriefLanguage } from "./types";

type ReaderSummaryKind = "proceedings" | "answer";

const coalesceSummary = createSingleFlight();

function normalizeSummaryQuestion(question: string): string {
  return question.trim().replace(/\s+/g, " ");
}

export function summaryCacheKey({
  kind,
  question,
  language,
  snapshot,
  providerIdentity,
  assemblyVersion = SUMMARY_ASSEMBLY_VERSION,
}: {
  kind: ReaderSummaryKind;
  question: string;
  language: BriefLanguage;
  snapshot: unknown;
  providerIdentity: string;
  assemblyVersion?: number;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        assemblyVersion,
        kind,
        normalizeSummaryQuestion(question),
        language,
        providerIdentity,
        snapshot,
      ]),
    )
    .digest("hex");
}

// Shared persistent cache + process-local single-flight coalescer for condensed
// /ask summaries. Only cacheable (non-fallback) results are stored so transient
// provider errors never poison future reloads.
export function loadOrCreateReaderSummary<T>(
  prisma: PrismaClient,
  {
    key,
    kind,
    language,
    parseCached,
    generate,
  }: {
    key: string;
    kind: ReaderSummaryKind;
    language: BriefLanguage;
    parseCached: (raw: unknown) => T | null;
    generate: () => Promise<{ value: T; cacheable: boolean }>;
  },
): Promise<T> {
  return coalesceSummary(key, async () => {
    const cached = await findReaderSummary(prisma, key);
    if (cached) {
      const parsed = parseCached(cached.summary);
      if (parsed !== null) return parsed;
    }
    const { value, cacheable } = await generate();
    if (cacheable) {
      await saveReaderSummary(prisma, {
        key,
        kind,
        language,
        summary: value as Prisma.InputJsonValue,
      });
    }
    return value;
  });
}
