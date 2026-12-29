import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { createSingleFlight } from "../../in-flight";
import { SUMMARY_ASSEMBLY_VERSION } from "../constants";
import { findReaderSummary, saveReaderSummary } from "../db/index";
import type { BriefLanguage } from "./types";

type ReaderSummaryKind = "proceedings" | "answer" | "simple";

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
// /ask summaries. Only cacheable (complete, non-fallback) results are stored so
// transient provider errors or partial outputs never poison future reloads.
export async function loadOrCreateReaderSummary<
  T extends Prisma.InputJsonValue,
>(
  prisma: PrismaClient,
  {
    key,
    kind,
    language,
    canGenerate = true,
    beforeSpend,
    parseCached,
    generate,
  }: {
    key: string;
    kind: ReaderSummaryKind;
    language: BriefLanguage;
    canGenerate?: boolean;
    beforeSpend?: () => Promise<void>;
    parseCached: (raw: unknown) => T | null;
    generate: () => Promise<{ value: T; cacheable: boolean } | null>;
  },
): Promise<T | null> {
  return coalesceSummary.guarded<T | null>(key, {
    check: async () => {
      const cached = await findReaderSummary(prisma, key);
      if (cached) {
        const parsed = parseCached(cached.summary);
        if (parsed !== null) return { hit: true, value: parsed };
      }
      if (!canGenerate) return { hit: true, value: null };
      return { hit: false };
    },
    beforeSpend,
    run: async () => {
      const generated = await generate();
      if (generated === null) return null;
      if (generated.cacheable) {
        try {
          await saveReaderSummary(prisma, {
            key,
            kind,
            language,
            summary: generated.value,
          });
        } catch (cause) {
          // Cache persistence is best-effort: never discard a paid, valid summary.
          console.error("Failed to cache reader summary", cause);
        }
      }
      return generated.value;
    },
  });
}
