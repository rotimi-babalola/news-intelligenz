# Follow-up switch-prompt calibration, 7 December 2026

This run measures scoped pinned retrieval against unscoped global retrieval on
bilingual follow-up questions. It is the empirical basis for
`FOLLOW_UP_SWITCH_CANDIDATE_FLOOR` and `FOLLOW_UP_SWITCH_MARGIN` in
`src/dip/constants.ts` and the switch rule in `src/reader/follow-up.ts`.

## Reproduction

```sh
pnpm build:collect
node --env-file=.env dist/scripts/evaluate-follow-up.js \
  fixtures/dip/follow-up-eval.json \
  > docs/evaluation/dip-follow-up-matrix-2026-12-07.json
```

The matrix covers 30 bilingual follow-up cases (15 English, 15 German) against
the `openai:text-embedding-3-small:9e33b9fd2b34` index on the `public` corpus
(`globalLimit = 20`), split across four classes:

- **Anaphoric on-topic** (10 cases): short or elliptical follow-ups that omit
  the proceeding title (`"When is this reorganisation supposed to take effect?"`,
  `"Wie hoch war das jährliche Fördervolumen des Bundes?"`).
- **Specific-detail on-topic** (6 cases): follow-ups naming concrete facts inside
  the pinned proceeding, including a step-only proceeding (`339930`).
- **On-topic / out-of-corpus unanswerable** (6 cases): missing facts (`2025`
  truck-toll revenue, `2045` kWh forecast) and nonsense queries (`lunar minerals`)
  that must stay pinned and abstain rather than switching.
- **Genuine topic shift** (8 cases): follow-ups asking about a different stored
  proceeding.

## What the matrix shows

### 1. Scoped retrieval is required for real follow-ups

Out of 16 on-topic follow-ups (`anaphoric` + `detail`), **10 failed to rank the
pinned proceeding inside the global top 20** (`8/10` anaphoric, `2/6` detail).
Without exact scoped retrieval within the pinned proceeding(s), those follow-ups
would fail with `proceeding_not_found`.

### 2. A bare margin rule triggers false switches on omnibus and anaphoric queries

On short anaphoric follow-ups, the pinned proceeding's similarity drops while
generic omnibus bills clear `PROCEEDING_EVIDENCE_FLOOR`:

| Case                                                       | Pinned   | `pinnedScore` | Top other                            | `topOther` |    Margin |
| ---------------------------------------------------------- | -------- | ------------: | ------------------------------------ | ---------: | --------: |
| EN anaphoric ("When is this reorganisation…")              | `339848` |      `0.3218` | `338348` (Customs / financial crime) |   `0.5150` | `+0.1932` |
| DE anaphoric ("Ab wann soll diese Neuordnung…")            | `339848` |      `0.4470` | `340166` (Tax record digitalisation) |   `0.6296` | `+0.1826` |
| DE anaphoric ("Wie hoch war das jährliche Fördervolumen…") | `340641` |      `0.5502` | `338317` (Haushaltsgesetz 2027)      |   `0.6579` | `+0.1077` |
| EN unanswerable (lunar minerals)                           | `340641` |      `0.1993` | `341789` (Raw materials)             |   `0.3809` | `+0.1816` |
| DE unanswerable (Mondmineralien)                           | `340641` |      `0.3072` | `342437` (Ukraine winter aid)        |   `0.5000` | `+0.1928` |

Any margin-only rule (or margin + `PROCEEDING_EVIDENCE_FLOOR`) falsely prompts a
switch on those on-topic and unanswerable follow-ups.

### 3. A two-condition per-language rule separates all 30 cases

Both a stronger per-language candidate floor (above the omnibus/anaphoric peak)
and a minimum margin over the pinned proceeding are required:

| Language       | Max non-switch `topOther` (when `margin > 0.10`) | Min topic-shift `topOther` | Min topic-shift `margin` | Chosen candidate floor | Chosen margin |
| -------------- | -----------------------------------------------: | -------------------------: | -----------------------: | ---------------------: | ------------: |
| English (`en`) |                                         `0.5150` |                   `0.5647` |                `+0.1317` |                 `0.54` |        `0.12` |
| German (`de`)  |                                         `0.6579` |                   `0.6942` |                `+0.1830` |                 `0.68` |        `0.14` |

Rule: prompt a switch to the strongest non-pinned, non-orphan candidate `c` when

1. `c.ranking.strongestEvidence >= FOLLOW_UP_SWITCH_CANDIDATE_FLOOR[language]`, **and**
2. `c.ranking.strongestEvidence - pinnedStrongestEvidence >= FOLLOW_UP_SWITCH_MARGIN[language]`.

On the 30-case matrix:

- **English (`15/15`):** `0/11` false switches across anaphoric, detail, and
  unanswerable cases; `4/4` true topic shifts detected.
- **German (`15/15`):** `0/11` false switches across anaphoric, detail, and
  unanswerable cases; `4/4` true topic shifts detected.
- Note on case 25 (EN grid charges 2029 while pinned to `340641`): the top
  candidate was `340178` (grid charges through 2045, `0.5647`) rather than
  `339848`. That is still a legitimate grid-charges shift away from higher
  education, and reflects retrieval ranking rather than switch-threshold error.

### 4. Pinned abstention floor prevents generic turn-1 recycling

`synthesizeBrief` always fills `matter`, `stage`, and document alignment
fallbacks when handed a non-empty dossier. Without a minimum relevance floor on
the pinned proceeding itself, an off-corpus follow-up (like lunar minerals,
where the pinned score is `0.1993` in English and `0.3072` in German) would
re-summarise the pinned proceeding instead of abstaining.

| Language       | Max out-of-corpus `pinnedScore` | Min on-topic `pinnedScore` (anaphoric) | Chosen pinned floor |
| -------------- | ------------------------------: | -------------------------------------: | ------------------: |
| English (`en`) |                        `0.1993` |                               `0.3218` |              `0.28` |
| German (`de`)  |                        `0.3072` |                               `0.3957` |              `0.36` |

When no pinned proceeding has stored evidence clearing
`FOLLOW_UP_PINNED_EVIDENCE_FLOOR[language]`, the follow-up abstains directly
(`dossiers: []`) without invoking brief generation.

## Limits of this calibration

- **Small single-author fixture:** 30 cases across 7 proceedings is enough to
  avoid blind guesses and catch the omnibus-bill trap, not enough to claim
  statistical precision across the full corpus.
- **Narrow German headroom above omnibus bills:** `Haushaltsgesetz 2027` reached
  `0.6579` on an anaphoric funding question, only `0.022` below `0.68`. Revisit
  these constants if a larger follow-up set or a different embedding model is
  introduced.
