// Tunables, external names and shared literals for the DIP pipeline. Keep
// values that shape behaviour here so each folder can be reviewed at a glance.

// DIP API
export const DIP_API_BASE_URL = "https://search.dip.bundestag.de/api/v1";
export const DIP_API_TIMEOUT_MS = 30_000;
export const VORGANG_ENDPOINT = "/vorgang";
export const STEPS_ENDPOINT = "/vorgangsposition";

// Collection
export const DEFAULT_ELECTORAL_TERMS = [21, 20];
export const LOCAL_PROCEEDING_CAP = 1000;
export const PAGE_FETCH_ATTEMPTS = 3;
export const PAGE_WRITE_BATCH_SIZE = 100;
export const STEP_FILTER_BATCH = 50;
export const DIP_SYNC_CONCURRENCY = 4;
export const DIP_PARENT_FETCH_CONCURRENCY = 6;
// PDF background queue: documents dated in the previous 14 days.
export const HOT_DOCUMENT_MS = 14 * 24 * 60 * 60 * 1000;
export const SYNC_OVERLAP_MS = 6 * 60 * 60 * 1000;

// Documents
// Measured on Drucksache 21/7300 (275,730,215 bytes, 3,561 pages): the extract
// shape peaks at 2.5x the source size, so this bound tracks the 2 GB cron plan
// rather than a guess. Re-measure before raising it with the plan.
export const MAX_PDF_BYTES = 600_000_000;
export const DOCUMENT_MEMORY_BUDGET_BYTES = 200_000_000;
export const DOCUMENT_DRAIN_CONCURRENCY = 10;
export const PDF_FETCH_TIMEOUT_MS = 30_000;
export const DOCUMENT_BACKFILL_BATCH_SIZE = 100;
export const DOCUMENT_CHUNK_SIZE = 1200;
export const DOCUMENT_CHUNK_OVERLAP = 200;
export const DOCUMENT_CHUNK_BATCH_SIZE = 500;
export const MAX_DOCUMENT_PAGE_TEXT = 2000;
export const MAX_SECTION_HEADING_LENGTH = 200;

// Search
export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_TIMEOUT_MS = 120_000;
export const DOCUMENT_INSTRUCTION = "";
export const QUERY_INSTRUCTION =
  "Given a German or English query, retrieve relevant German parliamentary proceedings and steps";
export const DOSSIER_STEP_WEIGHT = 0.005;
export const DOSSIER_RECENCY_WEIGHT = 0.03;
export const DOSSIER_CURRENT_ACTIVITY_WEIGHT = 0.02;
export const DOSSIER_CURRENT_ACTIVITY_DAYS = 30;
export const DOSSIER_STEP_COUNT_CAP = 10;
export const DOSSIER_DOCUMENT_LIMIT = 3;
// Candidate-first retrieval ranks this many nearest eligible chunks before
// joining documents, steps and pages. It bounds the join cost; raise it if
// reviewed evidence coverage drops.
export const DIP_SEARCH_CANDIDATE_LIMIT = 200;
// The initial HNSW candidate list. It must cover the candidate window;
// iterative scanning continues past it when model/instruction or eligibility
// filters remove tuples.
export const DIP_SEARCH_HNSW_EF_SEARCH = 200;
// Upper bound for an iterative HNSW scan. A filtered scan stops here; if that
// leaves no rows, the exact fallback answers instead of returning nothing.
export const DIP_SEARCH_HNSW_MAX_SCAN_TUPLES = 20_000;
// Scoped retrieval reserves this many eligible candidates per requested
// proceeding, so one document-heavy proceeding cannot exhaust another's share.
export const DIP_SEARCH_DOCUMENTS_PER_PROCEEDING = 5;
// All-entity scoped retrieval (proceeding + steps + documents) reserves a wider
// candidate window per pinned proceeding before outerSearch caps each at 5 hits.
export const DIP_SEARCH_CANDIDATES_PER_PROCEEDING = 10;
// A proceeding joins the reader's answer only when its strongest evidence
// clears the floor for the question's language. The floors differ because an
// English question is embedded against German records: on the 30 November 2026
// calibration matrix every English abstention peaked at 0.38 and the weakest
// English answer reached 0.48, while German answers all cleared 0.65. The old
// shared 0.58 floor abstained on half the English questions it should answer.
export const PROCEEDING_EVIDENCE_FLOOR = { en: 0.44, de: 0.58 } as const;
// The default reading-length limit for one answer. The reader can lift it with
// "show all"; this is not a score cut-off: in the same matrix the fourth record
// usually sat within 0.02 of the third.
export const MULTI_PROCEEDING_LIMIT = 3;
// Reader selection searches this many dossiers before deciding.
export const PROCEEDING_SELECTION_LIMIT = 20;
// Follow-up switch thresholds calibrated on 7 December 2026
// (docs/evaluation/dip-follow-up-calibration-2026-12-07.md). A candidate must
// clear both its language floor (above omnibus-bill false positives) and the
// margin over the pinned proceeding before prompting a switch.
export const FOLLOW_UP_SWITCH_CANDIDATE_FLOOR = { en: 0.54, de: 0.68 } as const;
export const FOLLOW_UP_SWITCH_MARGIN = { en: 0.12, de: 0.14 } as const;
// Minimum evidence score required inside a pinned proceeding for a follow-up to
// generate claims rather than abstaining (prevents recycling generic matter/stage
// summaries on off-corpus follow-ups).
export const FOLLOW_UP_PINNED_EVIDENCE_FLOOR = { en: 0.28, de: 0.36 } as const;

// Jobs
export const EMBED_PROCEEDING = "embed_proceeding";
export const EMBED_STEP = "embed_step";
export const EMBED_DOCUMENT = "embed_document";
export const PROCESS_DOCUMENT = "process_document";
export const ON_DEMAND_PRIORITY = 10;
export const EMBED_JOB_BATCH_SIZE = 500;
export const EMBEDDING_BATCH_SIZE = 100;
export const EMBEDDING_OLLAMA_BATCH_SIZE = 32;
export const EMBEDDING_BATCH_MAX_CHARS = 240_000;
export const EMBEDDING_VOYAGE_BATCH_MAX_CHARS = 180_000;
export const EMBEDDING_DRAIN_CONCURRENCY = 6;
export const REINDEX_PAGE_SIZE = 500;
export const REINDEX_DOCUMENT_PAGE_SIZE = 100;

// Explain
export const EXPLAIN_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const EXPLAIN_TIMEOUT_MS = 120_000;
// Optional fast-model /ask summaries have deterministic fallbacks; bound them
// well below reverse-proxy timeouts so a stalled call never blocks briefs.
export const SUMMARY_TIMEOUT_MS = 15_000;
// Prompt or model changes already invalidate cached briefs through
// provider.identity. Bump this only when answer assembly or the stored answer
// shape changes without a prompt change; it is not a release version.
export const BRIEF_ASSEMBLY_VERSION = 18;
// Bump when condensed /ask summary assembly or stored summary shape changes
// without a prompt or model change.
export const SUMMARY_ASSEMBLY_VERSION = 1;
export const SUMMARY_MAX_LEAD_LENGTH = 360;
export const SUMMARY_MAX_TOPIC_LENGTH = 120;
export const SUMMARY_MAX_RELEVANCE_LENGTH = 360;
export const SUMMARY_MAX_POINT_LENGTH = 360;
export const SUMMARY_MAX_POINTS = 5;
export const SUMMARY_FALLBACK_MAX_POINTS = 4;
export const SIMPLE_SUMMARY_MAX_POINTS = 3;
export const SIMPLE_SUMMARY_MAX_STATUS_LENGTH = 260;
export const SIMPLE_SUMMARY_FALLBACK_MAX_POINTS = 3;
export const MAX_BRIEF_QUESTION_LENGTH = 1000;
export const MIN_CLAIM_QUOTE_LENGTH = 12;
