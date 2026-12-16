import type { PrismaClient } from "../../generated/prisma/client";
import {
  MAX_BRIEF_QUESTION_LENGTH,
  MULTI_PROCEEDING_LIMIT,
  SUMMARY_MAX_LEAD_LENGTH,
  SUMMARY_MAX_RELEVANCE_LENGTH,
  SUMMARY_MAX_TOPIC_LENGTH,
} from "../constants";
import {
  chatCompletionsProvider,
  emptyUsage,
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

const MAX_PROMPT_STEPS = 6;
const MAX_PROMPT_STEPS_LARGE = 2;
const MAX_PROMPT_EXCERPTS = 3;
const MAX_PROMPT_EXCERPTS_LARGE = 1;
const MAX_EXCERPT_CHARS = 280;
const MAX_PROMPT_TITLE_CHARS = 220;

const LEGAL_TAIL_PATTERNS = [
  /\s+(?:KOM|COM|SWD|JOIN)\(\d{4}\).*$/i,
  /\s+Ratsdok\..*$/i,
  /\s+(?:BR|BT)-Drs\..*$/i,
  /,\s+zur Änderung (?:der|des|von)\s+(?:Richtlinie|Verordnung|Verordnungen|Richtlinien)\b.*$/i,
  /\s+sowie zur (?:Aufhebung|Änderung)\b.*$/i,
  /\s+und zur Änderung weiterer\b.*$/i,
];

function trimAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const slice = text.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut =
    lastSpace >= Math.floor(maxLength * 0.55)
      ? slice.slice(0, lastSpace)
      : slice;
  return `${cut.replace(/[,;:\-–—\s]+$/, "").trimEnd()}…`;
}

// Shortens verbose official German/EU titles by stripping legal amendment tails
// and document codes before falling back to a clean word-boundary ellipsis,
// while retaining the full verbatim title when shortened.
export function shortenOfficialTitle(
  title: string,
  maxLength = SUMMARY_MAX_TOPIC_LENGTH,
): { short: string; full?: string } {
  const normalized = title.trim().replace(/\s+/g, " ");
  if (normalized.length <= maxLength) return { short: normalized };

  let candidate = normalized;
  for (const pattern of LEGAL_TAIL_PATTERNS) {
    const stripped = candidate
      .replace(pattern, "")
      .replace(/[,;:\s]+$/, "")
      .trim();
    if (stripped.length >= 24) candidate = stripped;
  }

  const short =
    candidate.length > maxLength ? trimAtWord(candidate, maxLength) : candidate;
  if (short === normalized) return { short };
  return { short, full: normalized };
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.length > maxLength
    ? `${trimmed.slice(0, maxLength - 1).trimEnd()}…`
    : trimmed;
}

function topExcerpts(dossier: Dossier, limit: number): string[] {
  const excerpts: string[] = [];
  const seen = new Set<string>();
  for (const hit of dossier.evidence) {
    const candidate =
      hit.entity === "dokument"
        ? hit.excerpt.status === "excerpt-eligible"
          ? hit.passage
          : null
        : (hit.summary ?? hit.title);
    const snippet = cleanText(candidate, MAX_EXCERPT_CHARS);
    if (!snippet || seen.has(snippet)) continue;
    seen.add(snippet);
    excerpts.push(snippet);
    if (excerpts.length >= limit) break;
  }
  return excerpts;
}

export function buildProceedingsPromptItems(
  dossiers: readonly Dossier[],
): ProceedingsSummaryPromptItem[] {
  const largeSet = dossiers.length > MULTI_PROCEEDING_LIMIT;
  const stepLimit = largeSet ? MAX_PROMPT_STEPS_LARGE : MAX_PROMPT_STEPS;
  const excerptLimit = largeSet
    ? MAX_PROMPT_EXCERPTS_LARGE
    : MAX_PROMPT_EXCERPTS;

  return dossiers.map((dossier) => ({
    proceedingApiId: dossier.apiId,
    title: dossier.title
      ? largeSet
        ? shortenOfficialTitle(dossier.title, MAX_PROMPT_TITLE_CHARS).short
        : dossier.title
      : null,
    type: dossier.type,
    deliberationState: dossier.deliberationState,
    firstActivity: dossier.firstActivity,
    lastActivity: dossier.lastActivity,
    steps: dossier.steps.slice(-stepLimit).map((step) => ({
      date: step.documentDate,
      institution: step.institution,
      label: step.label || step.title,
    })),
    excerpts: topExcerpts(dossier, excerptLimit),
  }));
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
};

// Generates (or loads from the shared PostgreSQL summary cache) a condensed
// Section 01 summary for the shown parliamentary proceedings. Returns null on
// provider failure or empty validated output, and only caches complete coverage
// of every shown proceeding so transient omissions never poison future reloads.
export async function generateProceedingsSummary(
  prisma: PrismaClient,
  { question, language, dossiers }: ProceedingsSummaryRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
): Promise<GeneratedProceedingsSummary | null> {
  if (!dossiers.length) return null;
  if (!question.trim() || question.length > MAX_BRIEF_QUESTION_LENGTH)
    return null;
  if (language !== "en" && language !== "de") return null;

  const allowedIds = [...new Set(dossiers.map((dossier) => dossier.apiId))];
  const key = summaryCacheKey({
    kind: "proceedings",
    question,
    language,
    snapshot: proceedingsSnapshotFingerprint(dossiers),
    providerIdentity: provider.proceedingsSummaryIdentity ?? provider.identity,
  });

  return loadOrCreateReaderSummary<GeneratedProceedingsSummary>(prisma, {
    key,
    kind: "proceedings",
    language,
    parseCached: (raw) => {
      const parsed = validateProceedingsSummaryResponse(raw, allowedIds);
      return parsed && parsed.items.length === allowedIds.length
        ? parsed
        : null;
    },
    generate: async () => {
      if (!provider.summarizeProceedings) return null;
      const startedAt = Date.now();
      try {
        const raw = await provider.summarizeProceedings({
          question: question.trim(),
          language,
          proceedings: buildProceedingsPromptItems(dossiers),
        });
        const validated = validateProceedingsSummaryResponse(raw, allowedIds);
        if (!validated) return null;
        const complete = validated.items.length === allowedIds.length;
        const usage = provider.usage?.() ?? emptyUsage();
        console.info(
          JSON.stringify({
            event: "proceedings_summary",
            count: dossiers.length,
            complete,
            language,
            questionHash: key.slice(0, 12),
            durationMs: Date.now() - startedAt,
            ...usage,
          }),
        );
        return { value: validated, cacheable: complete };
      } catch (cause) {
        console.error("Proceedings summary generation failed", cause);
        return null;
      }
    },
  });
}
