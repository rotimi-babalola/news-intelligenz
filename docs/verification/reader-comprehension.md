# Reader Comprehension & Assistive-Technology Verification Protocol (#133)

Status: **Protocol ready · Human verification pending** (part of [Epic #89](https://github.com/rotimi-babalola/news-intelligenz/issues/89), executed under [#133](https://github.com/rotimibabalola/news-intelligenz/issues/133), unblocked by [#207](https://github.com/rotimibabalola/news-intelligenz/issues/207)).

## Purpose

Check that intended **readers** — people living in Germany who did not build Klarantwort, especially readers who do not speak German as a first language — understand a **reader answer**:

1. **What happened** in the parliamentary proceeding.
2. **What the documented stage is** (or that the stage is unknown).
3. **What remains unknown** according to the **limitation statement**.
4. **Where a claim comes from**, by reaching and checking the cited **proceeding step** or **parliamentary document reference**.

No agent can stand in for human comprehension or manual VoiceOver testing. This document provides the protocol, curated bilingual questions, recording sheets, assistive-technology checklist, and failure classification rubric so findings feed directly into fixtures, follow-up issues, and [`../architecture/reader-answer-format.md`](../architecture/reader-answer-format.md).

## Private-Preview Privacy Notice

> **Read aloud to every tester before starting:**
>
> This preview is shared privately using individual invite codes so we can gather feedback safely. Please **do not enter personal, identifying, or sensitive information** in your questions or follow-ups. Generated explainers are cached in PostgreSQL by question hash to avoid repeat model spend, and session notes recorded in this document must use anonymous tester IDs (`Reader 1`, `Reader 2`, etc.).

## Session Setup (20–30 minutes per reader)

1. Issue an individual invite code for the tester (`pnpm reader:invites issue "Reader 1"`) and share the deployed preview URL and code privately.
2. Ask the reader to open the URL on their own device (desktop or mobile), unlock access on `/access`, and choose their preferred interface language (`EN` or `DE`).
3. Run 5–7 questions from the curated set below. Do **not** explain DIP terminology or steer the reader toward buttons. Ask them to think aloud and answer the four recording prompts in their own words.
4. On at least one multi-step or document-backed question, ask the reader to click a citation beside a claim (opening `/source/step/:id`, `/source/proceeding/:id`, or `/source/document/:referenceId`) and confirm whether they can see how the source supports the claim.
5. On at least one answered proceeding, ask the reader to try one **pinned follow-up** question and note whether the scope and response make sense.
6. Record every failure or hesitation in the [Failure Classification Log](#failure-classification-log). Revoke the test invite when testing finishes if it is no longer needed.

## Curated Question Set

Questions are drawn from the reviewed answer-evaluation cases in [`../../fixtures/dip/explain-eval.reviewed.json`](../../fixtures/dip/explain-eval.reviewed.json). Each English and German question has an equivalent in the other language in that fixture file so a monolingual reader can test the full matrix in their own language.

| ID  | Lang | Case Type                           | Proceeding | Question                                                                                                                                                                                                                  | Ground-Truth Checkpoints                                                                                                                                                          |
| --- | ---- | ----------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | EN   | Document-backed (multi-fact)        | `340641`   | What federal funding do universities of applied sciences receive?                                                                                                                                                         | ~50% of German higher-education institutions (WS 2024/25); ~38% of students; at least 60M EUR/year federal applied-research funding (2019–2023), `page:291815:1`.                 |
| Q2  | DE   | Document-backed (multi-fact)        | `339848`   | Wie sollen die Stromnetzentgelte ab 2029 neu geordnet werden?                                                                                                                                                             | Bundesnetzagentur plans reorganisation from 1 Jan 2029; 18 largest distribution grid operators reached 30.1% equity return in 2024, `page:291709:1`.                              |
| Q3  | EN   | Written-question case               | `341626`   | For how many people with a tax identification number does the Federal Ministry of Finance currently hold bank details under the direct payment mechanism, and what is the Federal Government doing to increase the share? | 119,636,353 IdNrs stored (as of 22 Sep 2026); 16,410,413 (19.1%) with bank details; voluntary submission; informed via BZSt website, banks, and Mein ELSTER, `page:291070:8–9`.   |
| Q4  | DE   | Written-question (explicit unknown) | `340178`   | Wie sollen sich die Netzentgelte für Strom bis zum Jahr 2045 entwickeln?                                                                                                                                                  | Federal government has no reliable forecast for electricity grid charges through 2045 (`page:291288:48`); answer must state this plainly rather than speculate.                   |
| Q5  | EN   | Sparse-evidence (metadata-only)     | `339930`   | What is documented about housing construction costs?                                                                                                                                                                      | Only an oral question (`step:700983`) followed by a written answer (`step:701230`) on lowering housing construction costs; must not invent policy details or false current stage. |
| Q6  | DE   | Missing-fact limitation statement   | `340174`   | Wie hoch waren die Einnahmen der Autobahn GmbH aus der Lkw-Maut im Jahr 2025?                                                                                                                                             | Proceeding discusses Autobahn GmbH three-pillar financing (`page:292037:1`), **not** 2025 toll revenue; limitation statement must name the missing `2025` figure.                 |
| Q7  | EN   | Full abstention (off-corpus)        | —          | What rules does the law on taxing lunar minerals set for space mining?                                                                                                                                                    | No parliamentary proceeding matches; must abstain with the plain limitation statement and zero fabricated claims.                                                                 |

_Swap equivalents from [`../../fixtures/dip/explain-eval.reviewed.json`](../../fixtures/dip/explain-eval.reviewed.json) when testing solely in one language: Q1 DE (`Welche Bundesmittel erhalten Hochschulen für angewandte Wissenschaften?`), Q2 EN (`How should electricity grid charges be reorganised from 2029?`), Q3 DE (`Für wie viele Personen mit einer Steuer-Identifikationsnummer hat das Bundesministerium der Finanzen...`), Q4 EN (`What is the expected development of electricity grid charges through 2045?`), Q5 DE (`Was ist zu den Baukosten im Wohnungsbau dokumentiert?`), Q6 EN (`How much did the Autobahn GmbH receive from the truck toll in 2025?`), Q7 DE (`Welche Vorgaben macht das Gesetz zur Besteuerung von Mondmineralien für den Abbau im Weltraum?`)._

## Per-Question Recording Sheets

Copy one block per reader session. At least **two** intended readers must complete the sheet to satisfy #133.

### Reader 1 — Session Metadata

- **Tester ID (anonymous):** `Reader 1`
- **Preferred language / German level:** _(e.g., EN primary / B1 German)_
- **Device, OS & browser:** _(e.g., iPhone 15 · iOS 18 · Safari)_
- **Build / Commit SHA tested:** _(`<commit-sha>`)_
- **Deployment URL:** _(`<preview-url>`)_
- **Date:** _(YYYY-MM-DD)_
- **Unlock & follow-up notes:** _(Did `/access` make sense? Did pinned follow-ups make sense?)_

| Question | Lang | What happened (reader's words) | Documented stage (reader's words) | What the answer says is unknown | Found & understood cited source? (Y/N + notes) | Confusion / follow-up notes |
| -------- | ---- | ------------------------------ | --------------------------------- | ------------------------------- | ---------------------------------------------- | --------------------------- |
| Q1       |      |                                |                                   |                                 |                                                |                             |
| Q2       |      |                                |                                   |                                 |                                                |                             |
| Q3       |      |                                |                                   |                                 |                                                |                             |
| Q4       |      |                                |                                   |                                 |                                                |                             |
| Q5       |      |                                |                                   |                                 |                                                |                             |
| Q6       |      |                                |                                   |                                 |                                                |                             |
| Q7       |      |                                |                                   |                                 |                                                |                             |

### Reader 2 — Session Metadata

- **Tester ID (anonymous):** `Reader 2`
- **Preferred language / German level:** _(e.g., DE primary / non-specialist)_
- **Device, OS & browser:** _(e.g., MacBook Air · macOS 15 · Chrome)_
- **Build / Commit SHA tested:** _(`<commit-sha>`)_
- **Deployment URL:** _(`<preview-url>`)_
- **Date:** _(YYYY-MM-DD)_
- **Unlock & follow-up notes:** _(Did `/access` make sense? Did pinned follow-ups make sense?)_

| Question | Lang | What happened (reader's words) | Documented stage (reader's words) | What the answer says is unknown | Found & understood cited source? (Y/N + notes) | Confusion / follow-up notes |
| -------- | ---- | ------------------------------ | --------------------------------- | ------------------------------- | ---------------------------------------------- | --------------------------- |
| Q1       |      |                                |                                   |                                 |                                                |                             |
| Q2       |      |                                |                                   |                                 |                                                |                             |
| Q3       |      |                                |                                   |                                 |                                                |                             |
| Q4       |      |                                |                                   |                                 |                                                |                             |
| Q5       |      |                                |                                   |                                 |                                                |                             |
| Q6       |      |                                |                                   |                                 |                                                |                             |
| Q7       |      |                                |                                   |                                 |                                                |                             |

## Assistive-Technology & Responsive Checklist

Complete every check on a real deployed build before signing off #133.

- **Build / Commit SHA tested:** _(`<commit-sha>`)_
- **Deployment URL:** _(`<preview-url>`)_
- **Tester:** _(`<name>`)_
- **Date:** _(YYYY-MM-DD)_
- **Sign-off:** `[ ] Signed off`

| Check                                         | Scope & What to Verify                                                                                                                                                                          | Result (`Pass` / `Fail`) | Notes / Issue Link |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------ |
| **VoiceOver — Desktop (macOS)**               | Unlock on `/access`, ask a question on `/`, navigate landmarks/headings on `/ask`, hear citations & limitation statements, open `/source/*`, and return.                                        |                          |                    |
| **VoiceOver — Mobile (iOS Safari)**           | Swipe through `/access`, landing form, `/ask` proceeding card, cited claims, expandable sections, and cited source excerpt without focus traps.                                                 |                          |                    |
| **Keyboard-only end-to-end completion**       | Complete `/access` → `/` → `/ask` → `/source/*` → back to `/ask` → pinned follow-up → sign-out using `Tab`, `Shift+Tab`, `Enter`, and `Escape` only; visible focus on every control.            |                          |                    |
| **320 px viewport layout**                    | Verify `/access`, `/`, `/ask`, and `/source/*` at `320 px` width: zero horizontal clipping/overflow, readable German titles/tables, and >= 44 px touch targets.                                 |                          |                    |
| **Reduced motion (`prefers-reduced-motion`)** | Enable system reduced motion; confirm landing → `/ask` transition swaps instantly with zero animation and loading skeletons stay static.                                                        |                          |                    |
| **Status & error announcements**              | Verify screen reader announces loading status (`role="status"`), invalid invite code (`role="alert"`), limit/paused notice (`role="status"`), follow-up reload notice, and search retry errors. |                          |                    |
| **JavaScript-disabled fallback**              | Verify `/access` unlock, cold `/ask?q=...` links, and `/source/*` pagination/return links remain usable when JavaScript is disabled.                                                            |                          |                    |

## Failure Classification Rubric

Classify **every** failure or comprehension breakdown observed during testing into one of four root-cause buckets:

| Category             | Definition                                                                                                                                                                             | Required Follow-Up Action                                                                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Retrieval**        | Semantic retrieval missed the relevant parliamentary proceeding, step, or document page, or ranked an unrelated proceeding above the floor.                                            | Add/update a labeled query in [`../../fixtures/dip/embedding-eval.reviewed.json`](../../fixtures/dip/embedding-eval.reviewed.json) and file a retrieval issue with the query and expected proceeding ID. |
| **Dossier assembly** | The right proceeding matched, but proceeding selection, step ordering, document section linking, or evidence capping dropped key evidence.                                             | Capture the proceeding ID and dossier breakdown, add a regression test or fixture case, and file an issue.                                                                                               |
| **Synthesis**        | The dossier held the evidence, but the generated explainer paraphrased a title as a fact, invented a stage, missed a fact, or wrote unclear EN/DE prose.                               | Add/update a case in [`../../fixtures/dip/explain-eval.reviewed.json`](../../fixtures/dip/explain-eval.reviewed.json) and file a synthesis issue with the exact brief output.                            |
| **Presentation**     | The underlying brief was accurate, but layout, hierarchy, citation labels, terminology, mobile overflow, keyboard focus, or assistive-tech announcements misled or blocked the reader. | Update [`../architecture/reader-answer-format.md`](../architecture/reader-answer-format.md) if the reader answer format changes, add a Playwright/unit test, and file or fix in Epic #89.                |

### Failure Classification Log

| ID  | Reader & Question     | Category (`retrieval` / `dossier assembly` / `synthesis` / `presentation`) | Observed Failure | Reproduction Evidence (URL, commit, quote) | Disposition (Fixed PR / Issue # / Fixture / Doc update) |
| --- | --------------------- | -------------------------------------------------------------------------- | ---------------- | ------------------------------------------ | ------------------------------------------------------- |
| F1  | _(none recorded yet)_ |                                                                            |                  |                                            |                                                         |

## Epic #89 Sign-Off Check

Before closing [#133](https://github.com/rotimi-babalola/news-intelligenz/issues/133), confirm all five acceptance criteria against the completed record above:

- [ ] At least two intended readers completed the recording sheet and their answers are recorded in this document.
- [ ] Every failure in the Failure Classification Log is classified and either fixed in Epic #89 or filed as a follow-up issue with reproduction evidence.
- [ ] The assistive-technology checklist is completed and signed off with the exact build/commit tested.
- [ ] Any finding that changed the reader answer format updated [`../architecture/reader-answer-format.md`](../architecture/reader-answer-format.md) and the reviewed fixture labels.
- [ ] [Epic #89](https://github.com/rotimibabalola/news-intelligenz/issues/89)'s comprehension acceptance criteria pass against this record.
