# News Intelligenz

News Intelligenz helps immigrants living in Germany understand parliamentary activity through explanations in their language grounded in official records.

**Stack:** Next.js · TypeScript · PostgreSQL with pgvector · Prisma · Neon · Cloudflare R2 · DIP API · OpenAI-compatible embeddings

## What works today

DIP collection, local retrieval, and lazy linked-PDF processing. There is no user-facing site yet. The surfaces that exist are the `curl` and `pnpm` workflows below, read-only source views for cited records, and a read-only MCP server that lets a local LLM client search cited DIP evidence. Dated evaluation reports under [`docs/evaluation`](docs/evaluation) record the retrieval, citation and abstention measurements behind each decision.

The [current architecture](docs/architecture/phase-1-architecture.md) describes the target, and the [documentation](#documentation) list is the shortest route into the design decisions.

## Project status

The accepted [DIP-only decision](docs/adr/0007-dip-only-parliamentary-collection.md) removes editorial news feeds, news search, and article extraction from the target architecture. The local runtime still exposes the earlier news collection and inspection paths; this documentation change does not disable them. Already collected news data stays available for internal inspection until a later cleanup exports or backs it up and removes news-only code and tables. Older feed research, Phase 1 news criteria, and GitHub tickets that assume news collection are historical and need backlog review.

## Run locally

Requirements: Node.js **24 LTS**, pnpm **10.18.3**, and Docker with Compose.
Run commands from the repository root. Use `nvm install` / `nvm use` if you manage
Node through nvm. The runtime and Prisma approach are recorded in
[ADR 0003](docs/adr/0003-local-runtime-and-database-access.md).

```sh
pnpm install --frozen-lockfile
cp .env.example .env
docker compose up -d --wait
pnpm build
pnpm start
```

To use Neon Postgres instead of the Compose database, install the Neon CLI,
link the project, and deploy `neon.ts`:

```sh
npm i -g neon@latest
neon login
neon init -y --org-id <org-id> --project-id <project-id> --branch production \
  --services postgres
neon deploy
```

`neon deploy` writes `DATABASE_URL` and `DATABASE_URL_UNPOOLED` into `.env`.
Migrations use `DATABASE_URL_UNPOOLED`; application queries use the pooled
`DATABASE_URL`. PDFs stay in Cloudflare R2.

The [production migration workflow](.github/workflows/migrate.yml) runs
committed migrations on the existing Neon production branch on pushes to `main`
(including merged pull requests), and on a manual workflow run. Add a
`PRODUCTION_DATABASE_URL_UNPOOLED` secret to the protected `production`
GitHub Actions environment containing that branch's
**direct** connection string (without `-pooler` in the hostname). The migration
job fails clearly if the secret is missing. It runs `pnpm db:migrate`, so
repeated runs only apply pending migrations. A manual run from `main` can retry
a failed deployment.

The DIP embedding worker defaults to OpenAI `text-embedding-3-small`, requesting
1024 dimensions to match the existing pgvector column. Set `OPENAI_API_KEY`
or the provider-neutral `EMBEDDING_API_KEY` in a private environment file.
The provider protocol, endpoint, model, and instructions are configurable;
changing them creates a separate index identity automatically. See
[DIP embedding configuration](docs/evaluation/dip-embedding-evaluation.md) before
switching models so the new index can be backfilled.

To use optional local Ollama instead, set `EMBEDDING_API_FORMAT=ollama` and
`EMBEDDING_MODEL=qwen3-embedding:0.6b`, then download the model:

```sh
docker compose --profile embeddings up -d --wait
docker compose exec ollama ollama pull qwen3-embedding:0.6b
```

Ollama listens only on `127.0.0.1:11434`. PostgreSQL uses pgvector; the
existing `news-data` volume is preserved when Compose recreates the database
container with the pgvector image. If local Ollama already uses port 11434,
set `OLLAMA_PORT=11435` in `.env` before starting Compose and the app. Once
DIP proceedings and steps are collected, `POST /api/drain-dip` embeds one
pending proceeding, step or extracted PDF passage per call; failed jobs retain
their standard retry state.

To import a selected term manually, set `BUNDESTAG_API_KEY` in `.env`
and use a new run ID for each collection:

```sh
curl -X POST http://127.0.0.1:3000/api/collect-dip \
  -H 'Content-Type: application/json' \
  -d '{"runId":"manual-21-1","electoralTerm":21,"source":"live"}'
```

Unattended collection uses the same code as a script, which is what the daily
deployment cron calls:

```sh
pnpm collect:dip
```

It collects `DIP_ELECTORAL_TERMS` (default `21,20`) for both endpoints and
exits non-zero when any term or endpoint fails; the untouched checkpoint means
the next run's overlap window retries it. Set `DIP_RUN_HOUR=7` on the deployed
cron and schedule two triggers, `0 5 * * *` and `0 6 * * *` (UTC): the
Berlin-hour guard lets only the one that lands on 07:00 Europe/Berlin collect,
so daylight saving needs no schedule edit. The script collects only — PDF
fetching and embedding remain separate drains.

To compare hosted embedding models before choosing one for production, see
[DIP embedding comparison](docs/evaluation/dip-embedding-evaluation.md). The comparison
reindexes existing records under separate model identities, evaluates labeled
German and English queries, and uses a batch drain for backfill.

To measure answer coverage, citation support and abstention separately from
retrieval, see [DIP answer evaluation](docs/evaluation/dip-answer-evaluation.md). Run the
reviewed label set with `pnpm evaluate:explain`.

To replay a missed or failed period, set `DIP_BACKFILL_FROM` (and optionally
`DIP_BACKFILL_TO`, default now) and run `pnpm collect:dip`. An explicit window
bypasses the hour guard and is used verbatim for every scope; the checkpoint
still only moves forward. `DIP_PROCEEDING_CAP` optionally caps unique
proceedings per term.

Linked PDFs are extracted with [PyMuPDF](https://pymupdf.readthedocs.io/)
through `scripts/extract_pdf.py`, so the `python3` on `PATH` needs that package
once:

```sh
python3 -m pip install pymupdf
```

PDF fetching is independent of DIP collection: only references dated within the
previous 14 days are queued automatically, and `POST /api/drain-documents`
processes one queued document per call. To queue every older eligible reference
that has no current processed variant, run `pnpm backfill:document-jobs`
(`DRY_RUN=1` reports counts without queueing). It prints per-batch progress and
accepts `RESUME_FROM=<referenceId>` after a dropped connection. It only queues
work; the 15-minute drain cron or `pnpm drain:dip` then fetches and embeds each
document. Fetched PDF bytes are archived in
Cloudflare R2; extracted page text, overlapping LangChain passages, and derived
section outlines stay in PostgreSQL. A new variant derives its outline when its
PDF is processed; variants stored before outlines existed derive theirs with
`pnpm backfill:sections` (re-running is safe). Rows written before the move
can be archived in place with
`pnpm backfill:documents` (`DRY_RUN=1`
reports without uploading); the command re-fetches from `source_url` only when
the row still holds no bytes. DIP data use is governed by the
[official terms](https://dip.bundestag.de/documents/nutzungsbedingungen_dip.pdf),
including source attribution, document reproduction rules, and possible
third-party rights.

Search the embedded DIP records with a German or English query:

```sh
curl -X POST http://127.0.0.1:3000/api/search-dip \
  -H 'Content-Type: application/json' \
  -d '{"query":"release of petroleum reserves","limit":10}'
```

`limit` defaults to 10 and is capped at 20. Each result is a proceeding dossier:
its `apiId`, current `title`, `type`, and `deliberationState`, `firstActivity`
and `lastActivity`, the ordered `steps` timeline with linked documents, the
matching `evidence`, an inspectable `ranking` breakdown, and the summed `score`.
Evidence keeps at most two pages per document and five hits per proceeding, so
one omnibus PDF cannot crowd out other proceedings. A record appears only after
its current version's embedding job succeeds; `dokument` evidence carries the
matched passage, document reference, page and chunk numbers, and the original
`pdf_url`. Only the latest fetched content variant is searchable. Search
requires the configured embedding provider; collection and stored source
records remain available if it is offline.

To query the same evidence from an LLM, see [MCP server](#mcp-server).

Request a cited document on demand. This returns stored metadata and the
original `pdf_url` immediately, and raises an unprocessed document to the front
of the processing queue:

```sh
curl http://127.0.0.1:3000/api/documents/29701499
```

Repeated requests reuse the one processing job for that document revision.

### Legacy news runtime

The following RSS and fixture commands document paths still present in the
local runtime. They are outside the DIP-only target and will be removed in a
later cleanup. Do not use them as the new collection plan.

In another terminal, import the deterministic synthetic feed (no network):

```sh
curl -X POST http://127.0.0.1:3000/api/collect-fixture \
  -H 'Content-Type: application/json' \
  -d '{"runId":"f001"}'
```

Open the local status report with `pnpm status:collection`. The fixture produces
two valid publications (German and English) and one rejected candidate. Runs,
candidates and discoveries remain in PostgreSQL; `pnpm studio` opens Prisma
Studio when you need to inspect individual rows.

Collection runs through the API, one call per feed, so each feed's results and
failures stay visible:

| Endpoint                           | Behaviour                                                    |
| ---------------------------------- | ------------------------------------------------------------ |
| `POST /api/collect-all`            | Fetches all nine public-news feeds, one run per feed         |
| `POST /api/collect`                | Fetches only the Deutschlandfunk Nachrichten feed by default |
| `POST /api/collect` with `feedUrl` | Imports any RSS 2.0 URL instead, stored under a per-host     |
|                                    | publisher scope with a distinct feed ID for operator QA      |
| `GET /api/verify-all`              | Checks all nine live endpoints without persisting anything   |
| `GET /api/verify?feedUrl=…`        | Checks one feed without persisting anything                  |

Request bodies and query strings are validated with Zod; invalid requests get
HTTP 400 with the details, while collection failures surface as HTTP 500.

Each run appears alongside the others and remains in PostgreSQL. `pnpm status:collection`
prints run and job counts plus exhausted jobs; all records remain inspectable in
Prisma Studio. Extracted article text is
versioned; feed descriptions are never retained. Operator and legacy news routes
stay restricted to loopback hosts; invited reader deployment is documented in
[Private preview deployment (Render)](#private-preview-deployment-render).

`pnpm start` (and `pnpm dev`) applies the Prisma migrations
automatically. Use `pnpm db:migrate` to apply them separately. `pnpm start`
defaults to binding `127.0.0.1:3000` so local operator routes stay loopback-only,
and honors `HOST` and `PORT` (along with `DATABASE_URL`) from `.env` or the
environment. The Compose credentials are local development defaults.

```sh
# Replay: returns the stored result without changing rows
curl -X POST http://127.0.0.1:3000/api/collect-fixture \
  -H 'Content-Type: application/json' \
  -d '{"runId":"f001"}'
# New encounter: same publications, new discoveries
curl -X POST http://127.0.0.1:3000/api/collect-fixture \
  -H 'Content-Type: application/json' \
  -d '{"runId":"f002"}'
```

A run ID identifies one immutable feed input. Changed XML requires a new run ID;
a live feed that changed between snapshots is a different input, so use a fresh
run ID per live collect. Candidate counts count feed entries; discovery counts
count distinct publications per feed/run. Publication identity uses
publisher-scoped GUIDs or exact original URLs, without headline matching.
Conflicting identity evidence rejects the candidate for inspection. Permitted
article text is fetched and versioned, and resolved URLs become identity evidence.

Stop the dev server with Ctrl-C. `docker compose down` stops PostgreSQL while keeping
its named volume; `docker compose up -d --wait` restores access to the saved data.
Do not add `--volumes` unless you intend to delete that data. The schema is owned
by Prisma; `pnpm exec prisma migrate reset` resets a disposable database to the
migration history.

### Verification

```sh
pnpm test
pnpm test:integration # Requires the running local PostgreSQL service and .env
pnpm check
pnpm format
```

The integration test creates and removes its own isolated schema. It collects
through the API in separate processes, restarts the app, compares persisted rows and
rendered pages, and checks idempotent/concurrent replay, distinct discoveries,
identity conflicts, transaction rollback and HTML escaping. It does not stop
your database. Database outages roll back the current transaction; retry the same
run after restoring connectivity. Malformed feeds receive a persisted failed run
result; SQL/connection failures are reported with a 500 response and roll
back all writes. Durable retry jobs are deferred.

## MCP server

The read-only MCP server lets a local LLM client search stored DIP evidence and
inspect proceedings and eligible stored document pages. By default, it listens at `http://127.0.0.1:3001/mcp`;
set `MCP_PORT` to change the port. It does not collect records or queue PDF
processing. Start it from the repository root with a configured `DATABASE_URL`
in `.env`:

```sh
pnpm db:migrate
pnpm mcp:invites issue "Reader name"
pnpm mcp
```

The invite command prints a token once, along with its ID. Give the token to
the invited reader over a private channel and keep it out of shell history,
logs, and source control. Clients send it as `Authorization: Bearer <token>`
on every `/mcp` request. Missing, invalid, or revoked tokens receive HTTP 401;
the limit is 60 requests per token per minute (HTTP 429 after that). Revoke an
invite by ID with `pnpm mcp:invites revoke <id>`. These commands run locally
with database access; token administration is not an MCP tool. An MCP token
does not authorize the local operator UI or API routes.

The server exposes three tools:

| Tool                  | Input                                                                              | Result                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_dip_evidence` | German or English `query` (1–1000 characters); optional `limit` (1–20, default 10) | Ranked proceeding dossiers with cited evidence, an inspectable ranking breakdown, and ordered step timelines                                                                                                                                   |
| `get_proceeding`      | Numeric proceeding `apiId` as a string                                             | Stored proceeding, ordered steps, and linked document references                                                                                                                                                                               |
| `get_document_pages`  | Numeric `referenceId`; optional `startPage` (default 1), `limit` (1–3, default 3)  | Latest eligible PDF variant with its section outline and page ranges, up to 2,000 characters per page, page numbers, source links, and attribution. Unknown or ineligible references return metadata only; missing pages return `unavailable`. |

Search results are proceeding dossiers. Each dossier carries the proceeding
`apiId`, current `title`, `type`, and `deliberationState`, `firstActivity` and
`lastActivity`, an ordered `steps` timeline, the matching `evidence`, and an
inspectable `ranking` breakdown whose contributions sum to `score`. Evidence
uses `entity` for the matched record type: `vorgang` is the proceeding,
`vorgangsposition` is a step, and `dokument` is a document page. `apiId`
identifies the matched evidence and `proceedingApiId` links a step or document
to its proceeding. For document evidence, `document.referenceId` is the document
ID and `source.apiId` is the linked step ID. Evidence includes `versionNo`,
cosine similarity `score`, and `source.url`; document evidence also includes
`page` when available and the matching `section` (`label`, `title`, `startPage`,
`endPage`) when the page falls in a detected outline. Dossiers and evidence
contain only current indexed versions, not historical versions or news records.

In an AI agent that supports MCP over Streamable HTTP, add a server named
`news-intelligenz` with URL `http://127.0.0.1:3001/mcp`. Configure its bearer
token from the issued invite, preferably through an environment variable or
the client's secret storage. The agent must send `Authorization: Bearer <token>`
on every request. Update any existing server entry that lacks authentication,
then reload the agent after starting `pnpm mcp`. Because the server binds to
`127.0.0.1`, the agent must run on the same machine.

Use the agent's MCP tool list to confirm the three tools appear, then ask:

> Use the `news-intelligenz` MCP tool `search_dip_evidence` to search for
> “Erdölreserven” with limit 5. Show each proceeding's title, timeline, and the
> evidence with its type, IDs, version, score, page if present, and source URL.
> Report any tool error.

Search needs the embedding provider configured in `.env` and a matching DIP
index. Provider or database failures return a tool error; an empty result set
can mean no matching current embeddings are stored. The server is for local
development only; public access is not enabled.

## Phase 1: parliamentary collection

The accepted target collects DIP parliamentary activity, not editorial news. It keeps
proceedings, steps, observed versions, document references, source provenance,
processing jobs, and checkpoints in PostgreSQL. Selected electoral terms cover all
proceeding types and the institutions returned by DIP. Local imports cap unique
proceedings at 1,000 across runs; nonlocal environments import the full selected
scope. New terms are added explicitly while earlier selections remain monitored.

Collection is planned for 07:00 Europe/Berlin with six hours of overlap and
independent recovery for the two DIP endpoints. No scheduler is wired in the
current repository. `POST /api/collect-dip` can be called manually with a
configured `BUNDESTAG_API_KEY`, a unique `runId`, an `electoralTerm`, and
`"source":"live"`. DIP records persist even if embedding or PDF processing
later fails. `pnpm status:collection` inspects counts, checkpoints, gaps, and
failed jobs.

Multilingual retrieval uses local Ollama and pgvector. Linked PDFs are queued
independently for recent document dates or on demand. Future English explainers
will use proceeding dossiers with claims cited to steps or document pages;
generated answers and the reader interface are outside this phase.

Phase 1 acceptance is the [DIP verification criteria](docs/architecture/dip-design-notes.md#verification-criteria)
plus seven consecutive scheduled DIP runs once scheduling exists. The original
RSS/search sample and contribution metrics are superseded.

## Private preview deployment (Render)

To deploy Klarantwort's web app on Render (Docker runtime,
[`Dockerfile.web`](Dockerfile.web), `/access` health check, pooled Neon
`DATABASE_URL`, and `pnpm reader:invites`), run the interactive setup wizard:

```sh
./scripts/setup-render-web.sh
```

Reader access modes are controlled by `READER_ACCESS_MODE`: `auto` (open on
loopback, invite cookie elsewhere), `invite` (always require an invite cookie),
`public` (open reader routes without an invite cookie while keeping server-side
Cloudflare Turnstile bot verification with a stateless signed cookie,
proxy-aware per-IP / IPv6 `/64` burst, personal daily, and concurrency limits,
the atomic `READER_GLOBAL_DAILY_LIMIT` daily cap, 16 KB request body cap, and
loopback-only operator isolation active), and `disabled` (instant kill switch
with zero database or model spend). Before enabling `READER_ACCESS_MODE=public`
in production, configure hard monthly spend limits directly in your embedding
and explainer provider dashboards as an external circuit breaker and set your
Turnstile environment variables (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`,
`TURNSTILE_EXPECTED_HOSTNAMES`, `READER_VERIFICATION_SECRET`). Do not activate
`READER_ACCESS_MODE=public` with Turnstile (without
`READER_BOT_VERIFICATION_BYPASS=1`) in production until the browser Turnstile
widget on `/` and the cold `/ask` verification interstitial (#246) have shipped.

See the [Render Web Service deployment guide](docs/reference/render-web-deployment.md)
for the complete service settings, required environment variables, invite
management commands, public-mode pre-launch checklist, and the
`READER_ACCESS_MODE=disabled` kill switch.

## Documentation

- [Render Web Service deployment](docs/reference/render-web-deployment.md) — Docker
  web build, Render settings, friend invites, kill switch, and setup wizard.

- [Current architecture](docs/architecture/phase-1-architecture.md) — DIP collection,
  processing, reliability, and acceptance.
- [DIP design notes](docs/architecture/dip-design-notes.md) — source scope and verification.
- [ADR 0007](docs/adr/0007-dip-only-parliamentary-collection.md) — why the
  project stopped targeting editorial news.
- [ADR 0008](docs/adr/0008-shared-read-only-mcp-access.md) — invited agent access
  to the shared DIP corpus.
- [ADR 0009](docs/adr/0009-r2-for-dip-pdf-variants.md) — R2 archive for fetched
  PDF variants.
- [Domain glossary](CONTEXT.md) — parliamentary terms.
- [ADR 0006](docs/adr/0006-proceeding-centric-explainers.md) — future grounded
  explanations in the reader's language.
- [DIP answer evaluation](docs/evaluation/dip-answer-evaluation.md) — reviewed English and
  German labels, answer coverage, citation support and abstention.
- [Original design interview](docs/architecture/phase-1-design-notes.md), [feed catalog](docs/research/phase-1-feed-catalog.md),
  and [feed verification](docs/verification/launch-feed-verification.md) — historical news
  design and implementation evidence.

The older GitHub Phase 1 tickets still include RSS/search assumptions. Review
them against ADR 0007 before scheduling or deploying the next increment.
[Issue #42](https://github.com/rotimi-babalola/news-intelligenz/issues/42)
tracks removal of legacy news code and the later backed-up data and schema cleanup.

## License

This repository is public so the work can be read and evaluated. It is **not open source**: all rights are reserved, and no permission is granted to reuse, redistribute or deploy the code without written permission.

Collected DIP material remains subject to the [official DIP terms](https://dip.bundestag.de/documents/nutzungsbedingungen_dip.pdf), including source attribution, document reproduction rules, and possible third-party rights.
