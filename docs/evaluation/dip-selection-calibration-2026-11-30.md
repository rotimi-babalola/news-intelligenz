# Multi-proceeding selection calibration, 30 November 2026

This run decided how a reader question maps to the set of proceedings one
answer covers. It is the evidence behind the per-language floors, the evidence
ordering and the cap in `src/dip/constants.ts` and
`src/dip/search/selection.ts`.

## Reproduction

```sh
pnpm build:collect
node --env-file=.env dist/scripts/evaluate-selection.js \
  fixtures/dip/explain-eval.reviewed.json \
  > docs/evaluation/dip-selection-matrix-2026-11-30.json
```

(`pnpm evaluate:selection` runs the same script but writes pnpm's own banner to
stdout, so it is not used for capturing the file.)

The matrix covers the 18 reviewed questions in
[`fixtures/dip/explain-eval.reviewed.json`](../../fixtures/dip/explain-eval.reviewed.json)
against the top 20 dossiers each, on index
`openai:text-embedding-3-small:9e33b9fd2b34`. Every dossier records its
`proceedingVersionNo`, so a later run can detect a changed record. Sixteen
questions carry one labelled proceeding; two expect abstention. Each row holds
`strongestEvidence`, the gap to the next dossier, and the composite-score
components. Scores are recorded to four decimals; a re-run can differ in the
last digit because the embedding call is not bit-identical. Ranks and every
decision below are unchanged at that scale.

## What the matrix shows

### English questions score lower than German ones

| Language | Labelled proceeding, `strongestEvidence` | Abstention case maximum |
| -------- | ---------------------------------------: | ----------------------: |
| German   |                          0.6801 – 0.8976 |                  0.4999 |
| English  |                          0.4550 – 0.7428 |                  0.3809 |

The old shared floor of 0.58 sat inside the English positive range: it excluded
the labelled proceeding for the universities (0.5225), grid-charge (0.5342) and
housing (0.4550) questions. Before this change, an English reader who asked one
of those questions abstained where the German reader of the same question got an
answer. That is a fairness defect, not a tuning preference.

The separation windows are what the floors use:

- German: every abstention peaks at 0.4999, every labelled proceeding clears
  0.6801. Floor `0.58`, margin `0.08` above the negative and `0.10` below the
  positive.
- English: every abstention peaks at 0.3809, the weakest labelled proceeding
  reaches 0.4550. Floor `0.44`, margin `0.06` above the negative and `0.015`
  below the positive.

Both windows come from 16 labelled questions and 2 abstention questions, one
label each, one pass. Treat the numbers as provisional: the English margin is
narrow and the sample is small.

### Ranking by evidence beats ranking by the composite score

`buildDossiers` sorts by a composite of evidence plus step count, recency and
current activity. The labelled proceeding is not always the composite first:

| Question                            | Composite rank | Evidence rank |
| ----------------------------------- | -------------: | ------------: |
| German, grid charges from 2029      |              4 |             1 |
| English, grid charges from 2029     |              6 |             2 |
| German, tax-ID bank details         |              3 |             1 |
| English, housing construction costs |              3 |             2 |

Across the 15 labelled questions where the record was retrieved, ordering by
`strongestEvidence` moved the labelled proceeding up in 6 cases and down in
none. `selectProceedings` therefore ranks by evidence and treats the composite
score as a search-order detail, not a relevance signal.

### The cap of three is a reading length, not a score cut-off

For the cases with four or more records above the floor, the gap between the
third and fourth record is `0.037, 0.005, -0.071, 0.043, -0.008, -0.055` in
English and `-0.005, 0.025, 0.014, -0.068, 0.139, 0.045, 0.078, -0.071` in
German. In six of fourteen cases the fourth record scores higher than the
third. No elbow justifies three; the cap exists so one answer stays readable.

### The grouping unit is the `vorgang`

DIP models one bill as one `vorgang` with ordered `vorgangsposition` steps, so a
bill's readings cannot appear as separate records. The observed included sets
are distinct matters (for example: a climate-law report, the fuel-emissions
trading act and the 2027 budget for the emissions question). No stage
duplication exists to merge. A claim that repeats another section's exact
source (the same step, or the same page through the same step) is shown once; a
page reached through a different step stays separate, because its attribution
differs.

### A score floor does not keep off-topic records out

This is the finding that qualifies the acceptance criteria:

- For the German 2045 grid-charge question, the second record above the floor
  is an LNG guarantee application in Río Negro, Argentina (0.7981).
- For the Autobahn financing question, the second record is the emergency-care
  reform act (0.7652). A live run generated a sixteen-claim emergency-care
  timeline inside the Autobahn answer.
- The live LNG section answered the grid-charge question from a page inside its
  own document, so it was not wholly off-topic — but its title and timeline are
  about something else, which is exactly what confuses a reader.

`strongestEvidence` is a maximum over every chunk a proceeding owns, so long
records have more chances to score high: a budget act or an annual report
outranks a specific answer on almost any question. Score plus cap cannot
promise that no off-topic section appears. That promise needs a relevance
judgement per (question, proceeding), which is a separate change with its own
evaluation.

## Measured behaviour of the implemented shape

Recorded on the same corpus with `gpt-4o` through `EXPLAIN_BASE_URL`:

| Request                                                    | Wall time |          Sections |
| ---------------------------------------------------------- | --------: | ----------------: |
| Cold, three proceedings (German Autobahn question)         |    23.2 s |                 3 |
| Same question, cached                                      |     1.1 s |                 3 |
| Cold, one proceeding (German emergency-care question)      |    19.7 s |                 1 |
| Warm repeat, three proceedings (German 2045 grid question) |     1.1 s | 3, all cache hits |
| Cold, two proceedings (English housing question)           |     7.4 s |                 2 |

Parallel generation costs about 1.2× the single-section wall time, not 3×. The
token cost is structurally 3× and is not instrumented; the provider response
does not expose usage in this pipeline. A repeat question is served from the
per-proceeding brief cache in about 1 s.

Cold and pinned resolution were compared on two questions, and a third with the
ids in reverse URL order: identical section ids, order and statuses. The cache
key already covers question, language and proceeding, so the comparison is
exact rather than approximate.

## What is not validated

- **One labelling pass.** The relevance judgements behind the floors are a
  single author pass over the reviewed questions. A second independent pass is
  outstanding.
- **Inclusion precision is a lower bound.** Against the single-proceeding
  labels, 15 of 46 included records are the labelled proceeding. A second
  relevant proceeding counts as a miss under that label, so this number is not
  the precision a reader would experience. It is not evidence of quality and is
  not claimed as such.
- **Retrieval still misses.** The English tax-ID question's labelled
  proceeding did not reach the top 20 dossiers, so no floor can recover it; the
  answer simply omits the record.
- **No reader comparison.** A grouped answer is assumed to serve the reader
  better than a picker. No blind comparison with a reader other than the author
  has been run.

## Follow-ups this run does not settle

- A per-(question, proceeding) relevance gate, with its own negative set.
- A second label pass, and a negative set larger than two questions.
- Whether the English floor holds on a larger sample; the observed margin is
  narrow.
- Token cost per answer, once the provider exposes usage.
- The answer shows at most three sections. The page must say how many
  proceedings matched and let the reader reach the rest; the count and the
  higher cap are part of the answer page, tracked on
  [#130](https://github.com/rotimi-babalola/news-intelligenz/issues/130).
