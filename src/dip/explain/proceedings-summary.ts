import type { PrismaClient } from "../../generated/prisma/client";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  SUMMARY_MAX_LEAD_LENGTH,
  SUMMARY_MAX_RELEVANCE_LENGTH,
  SUMMARY_MAX_TOPIC_LENGTH,
} from "../constants";
import {
  chatCompletionsProvider,
  type ExplainerProvider,
  type ProceedingsSummaryPromptItem,
} from "./provider";
import { loadOrCreateReaderSummary, summaryCacheKey } from "./summary-cache";
import type { BriefLanguage, Dossier } from "./types";

type GeneratedProceedingSummaryItem = {
  proceedingApiId: string;
  topic: string;
  relevance: string;
};

export type GeneratedProceedingsSummary = {
  lead: string;
  items: GeneratedProceedingSummaryItem[];
};

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.length > maxLength
    ? `${trimmed.slice(0, maxLength - 1).trimEnd()}…`
    : trimmed;
}

// Validates model or cached output strictly against the allowed shown
// proceeding IDs, dropping any unknown or duplicate proceeding IDs.
export function validateProceedingsSummaryResponse(
  raw: unknown,
  allowedApiIds: readonly string[],
): GeneratedProceedingsSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { lead?: unknown; items?: unknown };
  const lead = cleanText(record.lead, SUMMARY_MAX_LEAD_LENGTH);
  if (!lead || !Array.isArray(record.items)) return null;

  const allowed = new Set(allowedApiIds);
  const seen = new Set<string>();
  const items: GeneratedProceedingSummaryItem[] = [];

  for (const entry of record.items) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as {
      proceedingApiId?: unknown;
      topic?: unknown;
      relevance?: unknown;
    };
    const proceedingApiId =
      typeof candidate.proceedingApiId === "string"
        ? candidate.proceedingApiId.trim()
        : "";
    if (
      !proceedingApiId ||
      !allowed.has(proceedingApiId) ||
      seen.has(proceedingApiId)
    )
      continue;
    const topic = cleanText(candidate.topic, SUMMARY_MAX_TOPIC_LENGTH);
    const relevance = cleanText(
      candidate.relevance,
      SUMMARY_MAX_RELEVANCE_LENGTH,
    );
    if (!topic || !relevance) continue;
    seen.add(proceedingApiId);
    items.push({ proceedingApiId, topic, relevance });
  }

  if (!items.length) return null;
  return { lead, items };
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Deterministic, order-independent snapshot of the shown proceedings and their
// step/document versions so any underlying record change invalidates the cache.
export function proceedingsSnapshotFingerprint(dossiers: readonly Dossier[]) {
  return [...dossiers]
    .sort((a, b) => compareText(a.apiId, b.apiId))
    .map((dossier) => ({
      apiId: dossier.apiId,
      proceedingVersionNo: dossier.proceedingVersionNo,
      steps: [...dossier.steps]
        .sort((a, b) => compareText(a.apiId, b.apiId))
        .map((step) => [
          step.apiId,
          step.versionNo,
          step.document?.referenceId ?? null,
          step.document?.pdfUrl ?? null,
        ]),
      evidence: [...dossier.evidence]
        .map((hit) =>
          hit.entity === "dokument"
            ? [
                hit.entity,
                hit.apiId,
                hit.versionNo,
                hit.document.referenceId,
                hit.document.pdfUrl ?? null,
                hit.page ?? null,
                hit.chunk ?? null,
              ]
            : [hit.entity, hit.apiId, hit.versionNo],
        )
        .sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b))),
    }));
}

export type ProceedingsSummaryRequest = {
  question: string;
  language: BriefLanguage;
  dossiers: Dossier[];
  proceedings: ProceedingsSummaryPromptItem[];
};

const ZERO_USAGE = {
  calls: 0,
  promptTokens: 0,
  completionTokens: 0,
  unmeteredCalls: 0,
};

// Generates (or loads from the shared PostgreSQL summary cache) a condensed
// Section 01 summary for the shown parliamentary proceedings. Returns null on
// provider failure or empty validated output without caching the failure.
export async function generateProceedingsSummary(
  prisma: PrismaClient,
  { question, language, dossiers, proceedings }: ProceedingsSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
): Promise<GeneratedProceedingsSummary | null> {
  if (!dossiers.length) return null;
  if (!question.trim() || question.length > MAX_BRIEF_QUESTION_LENGTH)
    return null;
  if (language !== "en" && language !== "de") return null;

  const allowedIds = dossiers.map((dossier) => dossier.apiId);
  const key = summaryCacheKey({
    kind: "proceedings",
    question,
    language,
    snapshot: proceedingsSnapshotFingerprint(dossiers),
    providerIdentity: provider.proceedingsSummaryIdentity ?? provider.identity,
  });

  return loadOrCreateReaderSummary<GeneratedProceedingsSummary | null>(prisma, {
    key,
    kind: "proceedings",
    language,
    parseCached: (raw) => validateProceedingsSummaryResponse(raw, allowedIds),
    generate: async () => {
      if (!provider.summarizeProceedings) {
        return { value: null, cacheable: false };
      }
      const startedAt = Date.now();
      try {
        const raw = await provider.summarizeProceedings({
          question: question.trim(),
          language,
          proceedings,
        });
        const validated = validateProceedingsSummaryResponse(raw, allowedIds);
        if (!validated) return { value: null, cacheable: false };
        const usage = provider.usage?.() ?? ZERO_USAGE;
        console.info(
          JSON.stringify({
            event: "proceedings_summary",
            count: dossiers.length,
            language,
            questionHash: key.slice(0, 12),
            durationMs: Date.now() - startedAt,
            ...usage,
          }),
        );
        return { value: validated, cacheable: true };
      } catch (cause) {
        console.error("Proceedings summary generation failed", cause);
        return { value: null, cacheable: false };
      }
    },
  });
}
