# Reader answer format

Status: accepted shape for the reader chat in [epic #89](https://github.com/rotimi-babalola/news-intelligenz/issues/89). Implementation: [`src/reader/answer.ts`](../../src/reader/answer.ts) for one proceeding, [`src/reader/grouped.ts`](../../src/reader/grouped.ts) for several.

A generated brief is the operator-facing record behind an explainer: it carries internal proceeding IDs, a retrieval score, per-claim source quotes and six claim categories. The reader answer is the same evidence in the order a reader needs it, with none of the operator detail.

## Order

1. **Short answer.** The direct answer the brief generated for the question (`answer`), followed by what the proceeding is about and where it stands (`matter` and `stage`). If those are all empty and the brief carries a single step claim, that step becomes the short answer rather than being dropped.
2. **Optional context.** The `documents` and `unresolved` claims: what the relevant document says and what remains open.
3. **Optional timeline.** The ordered `steps` claims, in the order the brief already established.
4. **Inline citations.** Every claim carries one citation label and the link to its proceeding step or document page.
5. **Limitation state.** The brief's qualification, or a limitation-only answer when the brief abstained.

An empty claim category is absent from the view model. The mapper never renders a heading with no claims under it, and it never drops the only supported claim.

## View model

```ts
type ReaderClaim = {
  text: string;
  citation: {
    kind: "document" | "step";
    label: string;
    url: string;
    lang?: "de";
  };
};

type ReaderAnswer = {
  language: "en" | "de";
  status: "supported" | "partial" | "abstain";
  shortAnswer?: ReaderClaim[];
  context?: ReaderClaim[];
  timeline?: ReaderClaim[];
  limitation: string | null;
};
```

Mapping rules:

- Claim text is copied from the brief. The mapper never paraphrases, summarises or invents it.
- The lead `answer` claim comes from the generator, which quotes and cites stored evidence; it is absent when the evidence does not answer the question. When the first generation yields no lead, it is filled by selecting an already-verified claim for that language, so the text, quote and citation are copied rather than rewritten. `matter` and `stage` are never promoted into the `answer` category: they follow it, or form the short answer when it is absent.
- `shortAnswer`, `context` and `timeline` appear only when they contain claims.
- The generator never puts an internal proceeding, step or document reference ID in claim text; the mapper copies claim text verbatim. No ID appears in a citation label. The citation `url` opens the read-only source view for the cited step or document page, which shows the stored text and links on to the original source; the URL may contain the source's own ID, but the visible `label` never does.
- No retrieval score, source quote, question, or raw JSON reaches the view model.

`status` follows the brief's answer confidence. `supported` means every claim category except the optional lead answer was filled and no fact was missing from the evidence. `partial` means the answer is usable but incomplete. `abstain` means no category held a supported claim.

## Several proceedings

One answer may cover up to three proceedings. The grouped answer keeps each
per-proceeding answer intact and adds the answer-level status and limitation:

```ts
type ReaderGroupedAnswer = {
  language: "en" | "de";
  status: "supported" | "partial" | "abstain";
  matched: number;
  sections: Array<{
    proceeding: {
      apiId: string;
      title: string | null;
      type: string | null;
      deliberationState: string | null;
      lastActivity: string | null;
      documentUrl?: string;
    };
    reason: SectionReason;
    answer: ReaderAnswer;
  }>;
  limitation: string | null;
  // Additive condensed summary synthesized strictly from verified claims.
  summary?: {
    lead: string;
    leadCitations?: ReaderCitation[];
    points: Array<{ text: string; citations: ReaderCitation[] }>;
    fallback?: boolean;
    gap?: {
      reasons: Array<Exclude<SectionReason, "answered">>;
      missingFacts?: string[];
      canRetry: boolean;
      note: string;
    };
  };
  // Additive deduplicated list of cited documents/pages and steps.
  citedSources?: Array<{
    kind: "document" | "step";
    label: string;
    url: string;
    lang?: "de";
  }>;
};
```

- Sections appear strongest evidence first. There is no separate merge step and
  no cross-section prose: a claim in a section is the same mapped claim the
  single-proceeding answer would show, with the citation its brief verified.
- A claim that repeats another section's exact source (the same step, or the
  same page through the same step) appears once, under the first section that
  cites it. A page reached through a different step stays separate, because its
  attribution differs. A section left with no claims is omitted rather than
  rendered empty.
- Answer status: `abstain` when no section survives, `supported` when every
  surviving section is supported, `partial` otherwise. The answer-level
  limitation uses the same sentences as a single answer.
- If one section fails to generate, the remaining sections are still returned;
  the request fails only when every included section fails.
- An issue that several proceedings answer never asks the reader to choose one.
  When nothing clears the evidence floor, the whole answer abstains with the
  existing limitation sentence.
- The cap is a reading length, not a match count. The page states how many
  proceedings matched and how many it shows, and lets the reader reach the
  rest; it never presents the capped number as the total.

The floors, cap and ranking are calibrated in
[`docs/evaluation/dip-selection-calibration-2026-11-30.md`](../evaluation/dip-selection-calibration-2026-11-30.md).

## When the timeline earns its place

The timeline is shown only when the brief carries at least two distinct documented steps. Claims about a single step never form a timeline: when the brief has a short answer they join the context, and when it has none they become it. A written question with a single question-and-answer pair therefore reads as a short answer plus its document citations, not as a timeline.

The mapper does not derive, sort or extend the timeline. It only decides whether the existing ordered steps are worth showing.

## Citation labels

| Language | Proceeding step     | Document page         |
| -------- | ------------------- | --------------------- |
| English  | `Proceeding step`   | `Document, page {n}`  |
| German   | `Verfahrensschritt` | `Dokument, Seite {n}` |

The label names the kind of source and, for a page, its page number. It never includes the internal reference ID. A page citation without a stored page number is labelled `Document` / `Dokument`. The link beside the label opens the stored step or document-page view, which links on to the original PDF at the cited page.

## Limitation and abstention

A limitation statement says plainly what the stored evidence cannot answer. It does not repeat the proceeding title, a date or a retrieval score as if that were an answer.

English:

- Missing facts: `The stored evidence does not contain the requested facts: {facts}.`
- Incomplete answer: `The stored evidence does not establish every part of the answer.`
- Abstention: `The stored evidence does not answer this question.`
- Missing proceeding record: `The proceeding record for this timeline is missing; no explainer can be offered.`

German:

- Missing facts: `Die gespeicherten Belege enthalten die gefragten Angaben nicht: {facts}.`
- Incomplete answer: `Die gespeicherten Belege klären nicht alle Teile der Antwort.`
- Abstention: `Die gespeicherten Belege beantworten diese Frage nicht.`
- Missing proceeding record: `Der Vorgang zu dieser Chronologie fehlt; es kann keine Erläuterung angeboten werden.`

A partial answer keeps its claims and ends with the incomplete-answer limitation. An abstention renders its own sentence alone, with no short answer, context or timeline. When the question asked for a specific fact the evidence does not hold, the limitation names that fact so the reader knows what is missing rather than merely that something is missing.

The brief already produces these sentences for the reader's language. The mapper forwards the qualification unchanged; it does not choose or translate limitation wording itself.

## Reading modes on `/ask` and summary grounding

`/ask` supports two URL-driven, zero-JavaScript reading modes selected by the `m` query parameter: **Simple** (default, clean URL with no `m` parameter) and **Detailed** (`m=detailed`). Whenever proceedings matched, a compact segmented `Simple | Detailed` (`Einfach | Ausführlich`) link control appears near the top of the reading area, and `m=detailed` is preserved across language switches (`EN | DE`), scope links (`Show all` / `Show top`), retries, copy-link, and `/source/*` return links (`SourceLinkContext`).

### Simple mode (default)

Simple mode replaces the visible `01` / `02` section split with one uncluttered plain-language answer card combining what the matched parliamentary proceedings mean and what their source documents establish:

- **No wasted summary calls**: Skips both the Section 01 `ProceedingsSummary` and Section 02 `AnswerSummary` LLM calls, running only one fast-model `summarizeSimple` call (`EXPLAIN_FAST_MODEL`, falling back to `EXPLAIN_MODEL`) after per-proceeding briefs finish. Switching to Detailed mode reuses the already-cached per-proceeding briefs from PostgreSQL.
- **Strict ID-bound grounding**: Consumes exclusively the already-verified claims produced by the per-proceeding briefs (assigned deterministic synthetic IDs `c1`, `c2`, ...) plus compact localized proceeding metadata, section reasons, and missing-fact labels—never raw unverified document passages, and with no second LLM verification pass.
- **Unified plain-language structure**: Direct answer `lead` (1–2 everyday sentences), 1–3 jargon-free takeaway `points`, a grounded parliamentary `statusLine` (from a validated `statusNote` or a deterministic localized fallback derived from proceeding metadata, never framing a proposal as enacted law), a localized coverage/limitation `gap` note (with a `"Try again"` link when retryable), a compact deduplicated footer `sources` strip (documents ordered before steps, disambiguated labels, plus a concise record count), and a `"Dig deeper"` link directly to Detailed mode (`m=detailed`).
- **Deterministic fallback & abstention**: Unknown/hallucinated claim IDs are stripped and uncited statements are dropped. Provider failures or empty validated outputs fall back deterministically (`fallback: true`) to top verified claims, proceeding status, `gap`, and `citedSources`. When every shown section abstains or fails, synthesis is skipped and the honest outcome card(s) render directly while keeping the mode switcher accessible whenever proceedings matched.
- **ADR 0006 & domain glossary note**: ADR 0006 and `CONTEXT.md` define a reader answer with a visible citation beside every claim. Simple mode preserves strict per-claim verification and ID-bound citation resolution in its view model (`leadCitations`, `points[*].citations`, `statusCitations`), but intentionally consolidates visible source chips into the deduplicated footer strip to reduce visual clutter—keeping claim-by-claim inline citations one click away in Detailed mode (`m=detailed`). If Simple mode stays the permanent default after reader testing, capture this presentation trade-off in an explicit ADR and `CONTEXT.md` update.
- **Additive API support**: `POST /api/ask` keeps its default Detailed response fields (`summary`, `citedSources`) unchanged and optionally accepts `mode: "simple" | "detailed"`, returning `simpleSummary` additively when `"simple"` is requested.

### Detailed mode (`m=detailed`)

Detailed mode preserves the two-section condensed layout above native `<details>/<summary>` inline disclosure controls (collapsed by default, with singular/plural EN and DE copy):

1. **`01 / THE PROCEEDING(S)`**: Streams a fast-model plain-language overview of the exact shown parliamentary proceedings (`selection.dossiers`) inside its own `Suspense` boundary independent of Section 02 brief generation. Unknown proceeding IDs are stripped, links are validated `/source/proceeding/...` URLs with active source context, and failures fall back deterministically to localized proceeding metadata. Expanding the inline disclosure reveals the full proceeding cards and step timelines.
2. **`02 / YOUR CITED ANSWER`**: After the per-proceeding explainer briefs finish, synthesizes a concise cited answer summary (short lead + 1 to 4 concise bullet points) in the reader's language using the fast model (`EXPLAIN_FAST_MODEL`, falling back to `EXPLAIN_MODEL`).
   - **Strict ID-bound grounding**: The synthesis call consumes exclusively the already-verified claims produced by the per-proceeding briefs (assigned deterministic synthetic IDs `c1`, `c2`, ...) plus section reasons and missing-fact labels, never raw unverified document passages. No second LLM verification pass is run.
   - **Deterministic citation attachment**: Post-processing resolves each statement's supplied claim IDs back to the exact verified `ReaderCitation` objects (localized labels and active source-context URLs), deduplicates repeated URLs per statement, and drops any generated statement lacking a valid supplied claim ID.
   - **Deterministic fallback**: If synthesis fails or no valid cited points survive validation, Section 02 falls back deterministically to the top verified direct-answer claims (`shortAnswer`, falling back to `context`/`timeline` only if `shortAnswer` is empty) with localized framing copy and `fallback: true`.
   - **Partial, mixed, and full-abstention states**: Partial or mixed answers display a brief localized gap note right inside the condensed view highlighting missing facts, unprocessed document text, unknown deliberation stages, abstained proceedings, or a `"Try again"` link when a section failed to generate. When every shown section abstains or fails, summary synthesis is skipped completely and the existing outcome card(s) render directly with no summary or disclosure toggle.
   - **Expanded breakdown**: Expanding Section 02 reveals a compact, deduplicated strip of the cited parliamentary document pages and proceeding steps (`citedSources`, documents ordered before steps) at the top, followed by the full per-proceeding cited claim cards and `"What remains unknown"` blocks.
3. **`03 / FOLLOW-UPS` (default-off feature flag)**: The follow-up section (both the pinned thread on answered pages and the unpinned form on error states and `/ask/fixtures/*`) is hidden by default behind `ASK_FOLLOW_UPS=1` (or `true`) via `areAskFollowUpsEnabled()` in `src/reader/follow-up.ts`. While disabled, abstained answers route their `"Ask another question"` link to `/` rather than `#follow-up`; enabling the flag restores the existing follow-up section and `#follow-up` anchor without code changes.

### Persistent summary caching

Simple summaries (`kind: "simple"`), Section 01 proceedings summaries (`kind: "proceedings"`), and Section 02 answer summaries (`kind: "answer"`) all persist in the shared PostgreSQL `reader_summaries` table via `src/dip/explain/summary-cache.ts`, with process-local single-flight coalescing for concurrent identical requests. Each cache key is a SHA-256 hash of `SUMMARY_ASSEMBLY_VERSION`, summary kind, whitespace-normalized question, language, provider/prompt identity, and a deterministic snapshot fingerprint covering underlying parliamentary proceeding, step, and document versions (plus `BRIEF_ASSEMBLY_VERSION`, verified brief claims, and for Simple mode compact localized proceeding metadata). Fallbacks, salvaged outputs, and mixed answers containing transient section failures (`generation_failed` / `provider_busy`) are never cached.
