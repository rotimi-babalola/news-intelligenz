# /ask Figma port, 5 December 2026

Reference: Figma file `lhJnrOT69GD2QzcuzMwm89`, page `0:1`. Branch:
`130-build-the-ask-reader-answer-page`.

The frames are now the single visual reference for `/ask`. The three reader
layouts (`workbench`, `brief`, `grid`) and the `v` switcher are gone. The page is
one scrolling reader: question, proceeding record, cited answer, follow-up and
footer.

## Decisions applied

- **D1** Layouts deleted. Old `?v=workbench`, `?v=brief` and `?v=grid` links still
  render the canonical page; the parameter is ignored.
- **D2** "Copy question link" copies `q`/`p`/`l`. It does not claim to copy the
  generated answer, because generation is non-deterministic.
- **D3** The answer page has its own 1120px measure (`--ka-ask-*` tokens and
  `ask.module.css`). `--ka-container` stays at 1312px for the landing page.
- **D4** Theme stays `system | light | dark`; the design's icon is the existing
  three-item menu.
- **D5** "About the evidence" is not linked; there is no route. The footer keeps
  the brand and the evidence note.
- **Example banner** The design's "Illustrative example" strip is a mock-data
  label. It renders only on `/ask/fixtures/*`; the live page has no banner.
- **E1** With 2–3 proceedings the page keeps the design's `01 / THE PROCEEDING`
  and `02 / YOUR CITED ANSWER` sections and repeats the dossier and answer
  blocks inside them. The page badge is the answer status; mixed sections carry
  their own reason badge.
- **E2** `missing[]` and `claims.unresolved` reach the reader separately. The
  unknown block is data-backed, not static prose.
- **E3** Page citations render the proceeding type and page ("Written question,
  p. 48"); step citations use the dossier's step label ("First reading",
  "Answer"). The label is composed in `src/reader/answer.ts` from the section's
  localized type; `src/dip/explain` is untouched, so the model payload did not
  move. The claim number is a view concern and stays in `AnswerView`.
- **E4** `proceedingType`, `deliberationState` and common `stepLabel` values map
  to English; German passes the stored value through. `src/reader/dip-labels.ts`
  documents the fallback.

`/ask` has no client page reducer: the URL and the server answer are the state.
The only local state is the copy confirmation, commented in `copy-link.tsx` as
ephemeral UI; the page, projections and view components stay separate.

## Long sections

- **01 / THE PROCEEDING** keeps the dossier card whole. The sticky bar carries
  the label, note, total step count and **Collapse**. The timeline is the scroll
  area (`--ask-timeline-max`, default `min(48vh, 480px)`) with a bottom fade
  and an always-visible **More steps** button. The card's facts and rounded
  bottom stay visible and the 18-step case no longer runs down the page. With
  several dossiers the 01 section is still as tall as its cards; the timeline
  cap and the section collapse are its controls, not a section-level cap.
- **02 / YOUR CITED ANSWER** uses the sticky bar for the eyebrow, claim count,
  status badge and **Collapse**; the answer body scrolls inside
  `--ask-body-max` (default `min(70vh, 900px)`). Its bottom edge carries the
  same always-visible **More claims** button; both controls scroll by 85% of the
  area and disappear at the end, so the reader knows more exists before the
  cursor enters the area. The collapse control is in the sticky header, so it is
  always reachable while the body is scrolled.
- Both sections collapse and expand. Collapsing scrolls the section header back
  under the sticky nav instead of leaving the reader to find it.
- The nav is sticky; the section bars stack below it (`--ask-nav`).
- A skip link goes to the cited answer. The two scroll areas are keyboard
  focusable regions with labels.
- **Back to top** sits at the end of the follow-up. It smooth-scrolls (reduced
  motion respected) and moves focus to the question heading.
- All arrows are SVG icons (`icons.tsx`): back, copy, source, step, outcome and
  back-to-top. No text arrows remain.

The 10-per-page pagination idea was not used: the answer is a citation stream,
and paging it would fragment the reading order and add a page index the URL does
not carry. The cap is configurable with `--ask-body-max` and
`--ask-timeline-max`; a page-size control can be added later without changing
the section model.

## German metadata

- The enum glossary in `src/reader/dip-labels.ts` is extended for the remaining
  common step labels. A label that still falls back to the stored German gets
  `lang="de"` in the timeline and in its citation chip.
- Proceeding titles are still the German DIP titles. They now carry a **DE**
  tag, `lang="de"` and an “Official record title in German.” note on English
  pages, instead of appearing as unmarked English-page text. The reviewed
  English-title translation is tracked in #158.
- The question heading carries its inferred language, so a German question on
  an English answer is announced correctly.
- The source views keep the official German text, mark the German fields with
  `lang="de"` and show “Official record in German. The English answer is a
  reading aid.” Source arrows are SVG icons as well.
- No claim quote, source page or stored evidence is translated; those remain the
  German text the citation verifier uses.

## Fixtures

`fixtures/ask/*.json` is frozen from real generated briefs for the question
"How should electricity grid charges be reorganised from 2029?":

| Fixture       | Real proceeding        | Reason                             |
| ------------- | ---------------------- | ---------------------------------- |
| `unprocessed` | 336979                 | `unprocessed_document`             |
| `missing`     | 340178                 | `missing_fact`                     |
| `multi`       | 336979, 340178, 339848 | unprocessed, missing fact, partial |
| `long`        | 338366                 | `missing_fact`, 18-step timeline   |
| `supported`   | 339848 (derived)       | `answered`                         |

Regenerate with `pnpm fixtures:ask`. The dev-only route
`/ask/fixtures/<name>` renders the same components; `?state=pending|retrying|failed|abstain`
renders the lifecycle states. It returns 404 unless `NODE_ENV` is development or
`ASK_FIXTURES=1`.

The `supported` fixture is derived: one real cited `documents` claim is copied
into `unresolved`, then the confidence is set to `supported`. No generated brief
in this sample reached `supported`; see the gap below.

## State coverage

| State                      | Where                                                                     |
| -------------------------- | ------------------------------------------------------------------------- |
| answered / supported       | fixture `supported`, `/ask` main frame                                    |
| partial                    | fixture `multi` (339848)                                                  |
| missing fact               | fixture `missing`                                                         |
| unprocessed document       | fixture `unprocessed`                                                     |
| unknown stage              | `sectionReason` table test + `Outcome`; no live proceeding forced into it |
| abstain (per section)      | `AnswerView` outcome                                                      |
| abstain (page, no dossier) | fixture `?state=abstain`                                                  |
| generating                 | fixture `?state=pending`                                                  |
| retrying                   | fixture `?state=retrying`                                                 |
| generation failed          | fixture `?state=failed`                                                   |
| selection errors           | page notice block (no frame; unchanged copy)                              |
| long timeline              | fixture `long` (18 steps, capped + collapsible)                           |
| some sections dropped      | "Showing X of Y" in the question context                                  |

## Verification

- `pnpm check` — passed.
- `pnpm test` — 296 pass, 1 skipped.
- `pnpm build` — passed (Next 16.4.6, Turbopack).
- Screenshots: `docs/verification/ask-page-figma-2026-12-05/`
  (`1440` light and dark, `768` light and dark, `320` light and dark, plus
  supported, pending, retrying, failed and abstain states, the long 18-step
  fixture, the collapsed state, the sticky 02 state, the source notice, and the
  landing page after the old ask CSS was removed).
- axe-core 4.10.2, WCAG 2.0/2.1 A/AA: 0 violations on long 1440 light, long
  320 light, long 1440 dark, the source proceeding, the source step, failed 1440
  light (and multi, missing, abstain, pending earlier).
- Interaction checks: collapsing 01 sets `aria-expanded="false"`, hides its body
  and returns the section to `top: 84px` under the sticky nav; at
  `scrollY=1700` the 02 bar is at `top: 72px`; the 02 body is 2273px tall with a
  700px viewport. **More steps** moves the timeline from 0 to 408px and **More
  claims** moves the answer from 0 to 595px; at the end the More claims button
  is removed. Back to top returns `scrollY` from 915 to 0 and focuses
  `question-heading`; the first Tab reaches the skip link, which scrolls to and
  focuses `answer-section`.
- Keyboard order on the `missing` fixture: skip link → brand → theme → back →
  copy → record → step → claims 1–4 → question input → Ask → footer brand. The
  live page adds the EN/DE links before the theme menu.
- Cold link: `/ask?q=…&p=340178&l=en` returned 200 in 2.1s with the record, the
  answer and the page citation in the HTML; no example banner. `?v=workbench`,
  `brief` and `grid` all returned the same page.

### Review follow-up

- A question longer than `MAX_BRIEF_QUESTION_LENGTH` renders the
  "question is too long" notice before any search or generation, matching the
  `/api/ask` boundary.
- `/ask` only generates for a document navigation, a client route fetch (RSC)
  or a headerless client such as curl. A subresource load (an `<img>` or
  `<iframe>` on another page) gets 404 instead of spending model calls.
- "Show all" keeps the pinned records: `matched` is the union of the pins and
  the above-floor matches, so the count and the rendered sections always
  describe the same set.
- Briefs generate at most three at a time, so a "show all" link cannot open one
  provider call per match.
- A DIP type or deliberation state that falls back to the stored German carries
  `lang="de"` in the record card and in a page citation.
- The generation body is a named `generateOnce` function; `explainUsage` exposes
  token totals only, since nothing consumes a per-model or cost breakdown.

- Answer contract: `pnpm evaluate:explain -- fixtures/dip/explain-eval.reviewed.json`
  (see below). The run is in
  `docs/evaluation/ask-page-answer-contract-2026-12-05.json`.

## Answer contract

`src/dip/explain` has no diff and the provider identity is unchanged
(`dbf599ca…31bf9c`). The evaluation is not an immutable snapshot: retrieval and
generation see today's corpus, and the model is stochastic. The before/after
summaries are:

| Run                   | Cases | Facts | Covered | Cited | Coverage | Citation | Answer rate | Abstain | Qualification | Failures |
| --------------------- | ----: | ----: | ------: | ----: | -------: | -------: | ----------: | ------: | ------------: | -------: |
| 2026-11-22 (baseline) |    18 |    32 |      12 |     9 |   0.4762 |   0.3690 |      0.8571 |       1 |             1 |       25 |
| 2026-12-05 (final)    |    18 |    32 |      10 |     9 |   0.4167 |   0.3810 |      0.7857 |       1 |             1 |       26 |

The movement is in factual coverage and answer rate; abstention and
qualification are unchanged. It is not attributable to this port: no generation
file changed, and the label that the frames needed is composed after generation
in `src/reader/answer.ts`.

One intermediate experiment did move the model: carrying the display-only
document kind inside `Evidence` changed the evidence object that the provider
serializes into the prompt, and the run moved to 12 covered / 12 cited / 0.4524
coverage / 0.7857 answer rate. That field was removed; the reader now takes the
type from the section, so the model payload is back to its previous shape.

## Search failure

The reported `/ask` 500 was the embedding provider returning HTTP 401:
`OPENAI_API_KEY` was invalid while `EMBEDDING_API_KEY` was unset, so
`searchProceedingDossiers` threw before selection. Retrieval now fails
gracefully:

- `selectForAnswer` logs the cause and returns `search_failed`.
- `AskPage` also catches unexpected selection errors; it renders the question,
  “The question search is unavailable right now. Try again.” and a retry link
  instead of a 500.
- `/api/ask` maps `search_failed` to 503.
- Verified with `EMBEDDING_API_KEY=invalid`: 200 with the friendly notice and
  retry; with a valid key the reported URL returns 200 and renders the answer.
- Operator fix: set `EMBEDDING_API_KEY` (the working explain key is valid for
  `text-embedding-3-small`) or replace the invalid `OPENAI_API_KEY`, then
  restart the dev server so `.env` is reloaded.

The React browser warning about a `<script>` tag is the pre-paint theme script,
not this failure.

## Follow-up form loading

The follow-up question form is a GET form, so it still works without
JavaScript. With JavaScript it now exposes a real submit state:

- the input and button are disabled while the next `/ask` route is pending;
- the button shows a spinner and “Asking…”;
- the help line becomes a `role="status"` live message, “Searching the stored
  records…”;
- the form carries `aria-busy="true"`;
- a same-question submit reloads the server route instead of leaving a stuck
  pending button;
- the form is keyed by the page question (`language:question`), so the new
  route remounts it and clears the pending state. Verified after navigating to
  `/ask?q=2027+budget&l=en`: the h1 is `2027 budget`, the button is back to
  `Ask`, the input is empty and `aria-busy` is `false`;
- the spinner is disabled under `prefers-reduced-motion`.

The state is local ephemeral UI and is commented as such in `follow-up.tsx`.
Screenshot: `docs/verification/ask-page-figma-2026-12-05/ask-form-pending.png`.

## Gaps still open

1. **`supported` is hard to reach.** `buildBrief` counts `unresolved` as a
   required section, so a brief with nothing unresolved is graded `partial`.
   The supported UI is rendered from a derived fixture. Fixing this changes the
   answer status contract and should be its own issue.
2. **`unknown_stage` has no live fixture.** No sampled proceeding had a null
   stage. The branch is covered by `test/ask-reasons.test.ts` and the `Outcome`
   component; add a derived fixture if visual proof is required.
3. **Multi-proceeding composition is an interpretation.** The frames show one
   dossier and one answer. This page repeats both under the existing 01/02
   sections rather than renumbering each proceeding.
4. **Record titles are not translated yet.** They now show the DE tag,
   `lang="de"` and the “Official record title in German” note. #158 tracks the
   precomputed/reviewed English-title translation and the on-demand fallback.
5. **DIP labels are a partial map.** Common types, states and step labels are
   mapped; an unknown value falls back to the stored German. The `shortcut:`
   comment in `src/reader/dip-labels.ts` marks the limit.
6. **Copy link copies the question.** It cannot reproduce the generated answer.
7. **No "About the evidence" page.** The footer link is removed rather than
   pointing at a missing route.
8. **DE is text-parity only.** The screenshots are English fixtures; the German
   run was not generated to avoid another model pass.
9. **Pending/retrying/failed are fixture routes.** They render the same
   components, but the live generation failure path was not forced.
