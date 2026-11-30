# Landing page controller/view refactor verification

> Superseded by #149 (30 November 2026): the proceeding picker, its `picker`
> state, `searchSucceeded(candidates)`, `searchSelected` and `pickerDismissed`
> were removed. This report records the #129 branch as verified at that time.

Branch: `129-build-the-landing-page-and-proceeding-selection-flow`
Scope: architecture refactor only. No visual redesign, copy change, API change or #149 work.

## State and event table

States are one discriminated union (`status`):

| Status      | Carries                              | Rendered state                                                                                      |
| ----------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `idle`      | `language`, `question`, `error`      | Editable form. Empty status line. Error alert plus retry when `error` is set.                       |
| `searching` | `language`, `question`               | `aria-busy`, submit disabled and labelled "Searching", polite live region "Searching proceedings…". |
| `picker`    | `language`, `question`, `candidates` | Modal picker open, question repeated, count in the description, searchable candidate list.          |

| Event                         | From                 | To                           | Notes                                                          |
| ----------------------------- | -------------------- | ---------------------------- | -------------------------------------------------------------- |
| `questionChanged`             | `idle`               | `idle`                       | Updates question, clears the error.                            |
| `questionChanged`             | `searching`          | `idle`                       | Controller aborts the in-flight fetch first.                   |
| `questionChanged`             | `picker`             | unchanged                    | Modal blocks the main field; illegal transition ignored.       |
| `languageChanged`             | any                  | same status, new language    | Persists to `localStorage`, updates `documentElement.lang`.    |
| `submitEmpty`                 | `idle`               | `idle` with `error: "empty"` | Controller focuses the input.                                  |
| `submitEmpty`                 | `searching`/`picker` | unchanged                    | Illegal transition ignored.                                    |
| `searchStarted`               | `idle`, non-empty    | `searching`                  | Controller starts fetch.                                       |
| `searchStarted`               | `idle`, blank        | `idle` with `error: "empty"` | Defensive; the controller checks first.                        |
| `searchStarted`               | `searching`/`picker` | unchanged                    | Double submit / modal are illegal.                             |
| `searchSucceeded(candidates)` | `searching`          | `picker`                     | Opens the modal.                                               |
| `searchSucceeded`             | `idle`/`picker`      | unchanged                    | Illegal transition ignored.                                    |
| `searchSelected`              | `searching`          | `idle`                       | Controller pushes `/ask?q&p&l`; question stays in state.       |
| `searchSelected`              | `idle`/`picker`      | unchanged                    | Illegal transition ignored.                                    |
| `searchFailed(code)`          | `searching`          | `idle` with error            | Server code or `network`; retry available.                     |
| `searchFailed`                | `idle`/`picker`      | unchanged                    | Illegal transition ignored.                                    |
| `pickerDismissed`             | `picker`             | `idle`                       | Candidates cleared, question kept, focus returns to the input. |
| `pickerDismissed`             | `idle`/`searching`   | unchanged                    | Illegal transition ignored.                                    |

Browser events map to the table:

- Enter in the question field submits unless composing (IME).
- Empty submit shows the empty error and focuses the input.
- Retry re-runs the search with the current question.
- Escape, the close button or the backdrop dispatch `pickerDismissed`.
- Selecting a candidate (mouse or keyboard) navigates to `/ask`.
- Back/forward restores the stored language; the landing question is not persisted.
- Tab order: brand link, EN, DE, question, Ask, three examples. In the dialog: close, search field, list; closing returns focus to the question field.

## File map

| Concern                            | File                                                             |
| ---------------------------------- | ---------------------------------------------------------------- |
| State, actions, reducer, selectors | `app/(reader)/_components/landing-state.ts`                      |
| Controller hook                    | `app/(reader)/_components/use-landing.ts`                        |
| Client boundary                    | `app/(reader)/_components/landing.tsx`                           |
| Presentational view                | `app/(reader)/_components/landing-view.tsx`                      |
| Question form                      | `app/(reader)/_components/question-form.tsx`                     |
| Status and alert                   | `app/(reader)/_components/status-alert.tsx`                      |
| Examples                           | `app/(reader)/_components/examples.tsx`                          |
| Proceeding picker                  | `app/(reader)/_components/proceeding-picker.tsx`                 |
| Messages (EN/DE)                   | `src/i18n/dictionaries/en.json`, `src/i18n/dictionaries/de.json` |
| Typed catalog                      | `src/i18n/catalog.ts`                                            |
| Locale, error codes, `isLocale`    | `src/i18n/types.ts`                                              |
| Plural/format/date helper          | `src/i18n/format.ts`                                             |
| Language persistence hook          | `src/i18n/use-language.ts`                                       |
| Server-safe i18n entry             | `src/i18n/index.ts`                                              |
| `/ask` page controller             | `app/(reader)/ask/page.tsx`                                      |
| `/ask` view                        | `app/(reader)/ask/ask-view.tsx`                                  |
| Reducer tests                      | `test/landing-state.test.ts`                                     |
| Message parity tests               | `test/landing-messages.test.ts`                                  |
| Durable convention                 | `docs/agents/frontend.md`, linked from `AGENTS.md`               |

## Checks

```
pnpm check   pass
pnpm test    235 tests, 234 pass, 1 skipped, 0 fail
pnpm build   pass
```

New tests cover every reducer transition, illegal transitions, error-code mapping, message key/shape/placeholder parity, error-copy coverage, plural selection, named-placeholder interpolation, locale guards and date fallback.

## Evidence

Screenshots: `docs/verification/landing-refactor/`.

| View                | Before                      | After                                                                 |
| ------------------- | --------------------------- | --------------------------------------------------------------------- |
| 1280 EN             | `before-1280-en.png`        | `after-1280-en.png` (pixel identical)                                 |
| 1280 DE             | `before-1280-de.png`        | `after-1280-de.png` (pixel identical)                                 |
| 1280 DE picker      | `before-1280-de-picker.png` | `after-1280-de-picker.png` (same layout; live candidate data differs) |
| 1280 DE empty error | —                           | `after-1280-de-empty-error.png`                                       |
| 1280 DE answer stub | —                           | `after-1280-de-ask.png`                                               |
| 320 EN              | `before-320-en.png`         | `after-320-en.png` (pixel identical)                                  |
| 320 DE              | `before-320-de.png`         | `after-320-de.png` (pixel identical)                                  |

Browser checks at 1280 and 320:

- Keyboard-only tab order unchanged; DE toggled with Shift+Tab then Enter.
- Picker opened for "Wohnungen" with 10 candidates, then Escape closed it and focus returned to `#question`.
- Forced `fetch` failure showed the German network error; retry after restoring the route reopened the picker.
- Empty submit showed the German empty error and focused the input.
- Starting a search in DE, toggling EN while the request was in flight and letting a single match resolve navigated to `/ask?…&l=en`; back restored the landing in EN with `localStorage` `en`.
- IME composition (`Input.imeSetComposition`) plus Enter did not submit; committing the text then pressing Enter opened the picker.

## Shared i18n

The catalogs, types and formatters now live in `src/i18n`, outside any route group. `src/i18n/use-language.ts` owns `localStorage`, `documentElement.lang` and `chooseLanguage`; `use-landing` composes it and keeps no storage code. Another route adds a page group to the same dictionaries and imports the same modules.

## Preserved fixes

- Language persists through `localStorage` and survives back/forward; `documentElement.lang` follows it.
- Picker repeats the question and shows the plural candidate count.
- The record note remains English-only; the German catalog stores `null` and the type allows it explicitly.
