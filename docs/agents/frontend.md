# Frontend pages

The reader pages are split into four parts. Keep the split when changing them.

## Shared localization

Localization is not owned by a route group. It lives in `src/i18n` so other routes reuse the same catalog and helpers:

- `dictionaries/en.json`, `de.json` — copy grouped by page: `{ "landing": { ... }, "ask": { ... }, "source": { ... } }`. Add a new page group there, not a new setup.
- `catalog.ts` — types derived from `en.json` and the `messages` lookup.
- `format.ts` — `format()`, `plural()` with `Intl.PluralRules`, and `formatDate()` / `formatLongDate()` with `Intl.DateTimeFormat`.
- `types.ts` — `Locale`, `isLocale`, `ERROR_CODES` and `ErrorCode`.
- `use-language.ts` — the client language hook: reads and writes `localStorage`, sets `document.documentElement.lang`, and exposes `chooseLanguage`.
- `index.ts` — the server-safe public entry for catalogs, types and formatters.

## Page controller and view

- **Controller** — a hook beside the page (`use-landing.ts`) owns page effects: `fetch` and `AbortController`, router navigation, abort handling and focus coordination. It calls `useLanguage()` for language persistence instead of writing storage itself. It returns state, messages and handlers, and contains no JSX.
- **State** — a separate `landing-state.ts` holds the discriminated-union state, actions, pure reducer and selectors. The reducer never fetches, reads storage or touches the DOM.
- **View** — `landing-view.tsx` and its focused components receive values, messages and callbacks only. No fetch, router, storage, translation lookup or business decisions. Keep each component under roughly 200 lines.
- **Page-level state** — one `useReducer` per page. `useState` is only for genuinely local ephemeral UI, with a comment justifying it. Locale state belongs to `useLanguage`, not the page reducer.

## Server-rendered answer page

`/ask` is not a client flow: the URL (`q`, `l`, `m`, `a`, repeated `p`) plus the server
answer are the page state. `app/(reader)/ask/page.tsx` resolves the record on
the server and renders the answer inside a Suspense boundary. It has no
controller, reducer or client page state. Selection and generation are shared
with `/api/ask` through `src/reader/ask.ts` (`selectForAnswer`,
`answerProceedings`); selection itself lives in the pure
`src/reader/selection.ts` so it is testable without a database.

`/ask` opens in **Simple** mode by default (clean URL omitting `m`), rendering
a zero-JS segmented `Simple | Detailed` (`Einfach | Ausführlich`) switcher
(`mode-switcher.tsx`) above a single plain-language answer card
(`simple-answer.tsx`) with a compact deduplicated sources footer strip and a
`"Dig deeper"` link to Detailed mode (`m=detailed`). Simple mode skips both
Section 01 and Section 02 summary LLM calls. In **Detailed** mode
(`m=detailed`), `01 / THE PROCEEDING(S)` and `02 / YOUR CITED ANSWER` use
zero-JS native `<details>/<summary>` inline disclosures
(`inline-disclosure.tsx`) below their condensed summaries. `m=detailed` is
preserved across `/ask` navigation controls and `/source/*` return links via
`src/reader/source-context.ts`.

The page is a set of server components plus small client islands for UI that
genuinely needs the browser: the scroll affordance, copy-link, theme,
back-to-top, long-title expansion, and the follow-up thread. Each `useState` in those smaller islands is ephemeral and
carries a comment. The pinned follow-up island follows the
controller/state/view split (`use-follow-up.ts`, `follow-up-state.ts`,
`follow-up-client.tsx`, `unpinned-follow-up.tsx`, `follow-up-form.tsx`,
`follow-up-turn.tsx`, `switch-prompt.tsx`) behind a Server Component gate in
`follow-up.tsx` to hold in-memory follow-up turns
and explicit switch choices without disturbing the server-rendered first turn.
On `/ask` (answered pages, error states, and `/ask/fixtures/*`), `follow-up.tsx`
gates the follow-up section behind the default-off `ASK_FOLLOW_UPS` feature flag
(`areAskFollowUpsEnabled()` in `src/reader/follow-up.ts`; set to `1` or `true`
to enable). While disabled, `answer-view.tsx` routes abstained answers' "Ask
another question" action through `HomeLink` to `/` (clearing the saved landing
draft) instead of `#follow-up`, while the follow-up client code,
`/api/ask/follow-up` route, and tests stay intact.

## Server-rendered cited source pages

`/source/step/[id]`, `/source/proceeding/[id]` and
`/source/document/[referenceId]` live under `app/(reader)/source` and share the
server-rendered `SourceShell` layout and `source.module.css` tokens. Like
`/ask`, they have no client page controller or reducer: the URL path, validated
query parameters (`src/reader/source-context.ts`), and read-only database views
are the page state, and every link, language switch, anchor and pagination
control works without JavaScript. Only the theme switcher and the shared
cited-page scroll hint (`app/(reader)/_components/scroll-area.tsx`, shared with
`/ask`) run in the browser.

Pure projections (`src/reader/source-views.ts`, `src/reader/source-document.ts`)
localize DIP metadata and dates while keeping official German records
untranslated with `lang="de"`. `proxy.ts` classifies `GET` and `HEAD` requests
to those three source routes as public read-only reader routes, separate from
operator endpoints and model-spending reader routes.

## Message rules

- JSON holds strings, arrays, plural forms and nulls. Never functions.
- Plural and count copy uses `{ "one": ..., "other": ... }`; `plural()` selects with `Intl.PluralRules` and interpolates `{count}`.
- Dates use `Intl.DateTimeFormat` through `formatDate()`.
- Types are derived from `en.json` in `catalog.ts`, so a missing key in code is a `tsc` failure.

## Parity check

`test/landing-messages.test.ts` compares the English and German key paths, value shapes and `{placeholder}` sets, and requires every `ErrorCode` in both catalogs. A missing or extra key fails `pnpm test`; a missing key in code fails `pnpm check`.

Run `pnpm check`, `pnpm test` and `pnpm build` before shipping a reader page.
