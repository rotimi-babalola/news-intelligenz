# Render Web Service deployment (private preview)

Klarantwort deploys to Render as a **Docker Web Service** using
[`Dockerfile.web`](../../Dockerfile.web), alongside the existing Render cron
jobs ([`Dockerfile.cron`](../../Dockerfile.cron)), Neon Postgres, and
Cloudflare R2.

Schema migrations stay in
[`.github/workflows/migrate.yml`](../../.github/workflows/migrate.yml) using
Neon's direct connection string (`PRODUCTION_DATABASE_URL_UNPOOLED`). The web
container starts Next.js directly without running `prisma migrate deploy` on
boot and omits Python/PyMuPDF.

## Interactive setup wizard

Run the interactive bash wizard from the repository root to walk stage by stage
through Render creation, secret entry, live smoke checks, and issuing the first
friend invite:

```sh
./scripts/setup-render-web.sh
```

The wizard opens the Render dashboard, never echoes secrets or overwrites your
local `.env`, checks `/access`, `/`, and operator route blocks on your deployed
URL, and offers to issue your first invite via `pnpm reader:invites`.

## Manual Render Web Service settings

| Setting            | Value                                                                            |
| ------------------ | -------------------------------------------------------------------------------- |
| Repository         | `rotimi-babalola/news-intelligenz` (branch `main`)                               |
| Language / Runtime | **Docker**                                                                       |
| Dockerfile Path    | `./Dockerfile.web`                                                               |
| Docker Command     | _(leave empty — container starts `next start -H 0.0.0.0` on Render's `PORT`)_    |
| Health Check Path  | `/access` (`GET` and `HEAD` return HTTP `200` with zero database or model spend) |

## Required runtime environment variables

Configure these in the Render Web Service **Environment** tab (never as Docker
build arguments or committed files). See [`.env.example`](../../.env.example)
for full defaults and descriptions.

### Database

- `DATABASE_URL` — Neon **pooled** connection string (hostname includes
  `-pooler`).
- Do **not** set `DATABASE_URL_UNPOOLED` on the web service; migrations run via
  GitHub Actions.
- Do **not** set Cloudflare R2 credentials (`R2_*`) on the web service; R2 is
  used only by the Render cron document worker (`Dockerfile.cron`), while reader
  and `/source/*` routes read extracted text and official `pdf_url` links from
  PostgreSQL.

### Embedding and explainer providers

- `EMBEDDING_API_FORMAT` — default `openai` (must match the indexed corpus).
- `EMBEDDING_MODEL` — default `text-embedding-3-small`.
- `EMBEDDING_API_KEY` (or `OPENAI_API_KEY` for the default OpenAI endpoint).
- Optional: `EMBEDDING_BASE_URL`, `EMBEDDING_INDEX_ID`.
- `EXPLAIN_MODEL`, `EXPLAIN_BASE_URL`, `EXPLAIN_API_KEY`, and optional
  `EXPLAIN_FAST_MODEL`.

### Reader access and usage limits

| Variable                                  | Recommended Render value                            | Purpose                                                                                                                                                        |
| ----------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `READER_ACCESS_MODE`                      | `invite` or `public`                                | Controls access: `auto` (default), `invite` (cookie everywhere), `public` (no invite), or `disabled`                                                           |
| `READER_DEFAULT_DAILY_LIMIT`              | `30`                                                | Default UTC-day question cap per invite (`invite` / off-loopback `auto` modes)                                                                                 |
| `READER_GLOBAL_DAILY_LIMIT`               | `150`                                               | Internal cross-instance UTC-day question cap across all readers in `invite` and `public` modes                                                                 |
| `READER_BURST_LIMIT_PER_MINUTE`           | `10`                                                | Rolling 60-second burst cap per invite in `invite`/`auto` modes                                                                                                |
| `READER_TRUSTED_PROXY_MODE`               | `cloudflare` (Render) or `traefik` (direct Dokploy) | Client IP extraction mode: `traefik` (single-hop rightmost `X-Forwarded-For`), `cloudflare` (`CF-Connecting-IP` for multi-hop/Cloudflare), or `none` (`local`) |
| `READER_PUBLIC_BURST_LIMIT_PER_MINUTE`    | `10`                                                | Rolling 60-second burst cap per normalized client IP / IPv6 `/64` in `public` mode                                                                             |
| `READER_PUBLIC_DAILY_LIMIT`               | `20`                                                | Personal UTC-day question cap per normalized client IP / IPv6 `/64` in `public` mode                                                                           |
| `READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT` | `2`                                                 | Maximum simultaneous in-flight model-spending requests per normalized client IP / IPv6 `/64` in `public` mode                                                  |
| `TURNSTILE_SITE_KEY`                      | _(from Cloudflare Turnstile)_                       | Public site key for the Turnstile Managed widget (required in `public` mode unless bypassed)                                                                   |
| `TURNSTILE_SECRET_KEY`                    | _(from Cloudflare Turnstile)_                       | Server-only secret key for Turnstile Siteverify (never expose to browser)                                                                                      |
| `TURNSTILE_EXPECTED_HOSTNAMES`            | `klarantwort.app`                                   | Comma-separated allowed hostnames returned by Siteverify; production must exclude `localhost` and `127.0.0.1`                                                  |
| `READER_VERIFICATION_SECRET`              | _(32+ random bytes)_                                | HMAC-SHA256 secret signing the stateless `HttpOnly` `klarantwort_verified` cookie (`openssl rand -base64 32`)                                                  |
| `READER_VERIFICATION_TTL_SECONDS`         | `1800`                                              | Lifetime of the signed verification cookie in seconds (default `1800` / 30 minutes)                                                                            |
| `TURNSTILE_SITEVERIFY_URL`                | _(optional)_                                        | Override Siteverify URL (defaults to Cloudflare's Siteverify endpoint; `http://127.0.0.1` / `localhost` allowed for local/E2E tests)                           |
| `READER_BOT_VERIFICATION_BYPASS`          | _(unset in production)_                             | Explicit local/CI test bypass (`1` or `true`). Never set in production                                                                                         |
| `READER_PUBLIC_ORIGIN`                    | _(optional)_                                        | Canonical `https://...` origin for `/access` redirects behind a proxy                                                                                          |

`READER_GLOBAL_DAILY_LIMIT` and `ReaderUsageDay.questionsCount` are strictly
internal operational limits and are never exposed in UI copy, HTML, JSON
payloads, or HTTP headers.

`HOST` defaults to `127.0.0.1` for local `pnpm start` so loopback security is
unchanged locally; `Dockerfile.web` binds `0.0.0.0` on Render's `PORT`
directly.

### Pre-launch checklist for `READER_ACCESS_MODE=public`

Before switching a deployed instance to `READER_ACCESS_MODE=public`:

- **Set hard monthly spend limits directly at the providers:** configure hard
  monthly billing/usage caps in **both** the embedding provider dashboard and
  the explainer model provider dashboard as an external circuit breaker.
- Confirm `READER_TRUSTED_PROXY_MODE` matches the live proxy path:
  - Use `traefik` **only** for single-hop direct TLS termination
    (Dokploy/Traefik), where the rightmost `X-Forwarded-For` entry is the
    visitor IP (ignores `CF-Connecting-IP`).
  - Use `cloudflare` on Render (which sits behind Cloudflare + Render's
    multi-hop proxy, where `traefik` mode would collapse all readers into a
    single proxy IP) or whenever Cloudflare orange-cloud sits in front of
    Dokploy. **Restrict origin ingress to Cloudflare IPs** when `cloudflare`
    mode is enabled so direct-to-origin callers cannot spoof
    `CF-Connecting-IP`.
- Confirm `READER_GLOBAL_DAILY_LIMIT` and the public per-client limits
  (`READER_PUBLIC_BURST_LIMIT_PER_MINUTE`, `READER_PUBLIC_DAILY_LIMIT`,
  `READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT`) match your intended ceilings.
- Configure Cloudflare Turnstile (one-time setup in **Cloudflare Dashboard →
  Turnstile → Add widget**, Managed mode; your domain does not need to use
  Cloudflare DNS or proxy):
  - Set `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`,
    `TURNSTILE_EXPECTED_HOSTNAMES` (production hostname(s) only, excluding
    `localhost` and `127.0.0.1`), and a random 32+ byte
    `READER_VERIFICATION_SECRET` (`openssl rand -base64 32`).
  - Leave `READER_BOT_VERIFICATION_BYPASS` and `TURNSTILE_SITEVERIFY_URL` unset
    in production. Missing config fails closed with `403
verification_unavailable`.
  - **Rollout prerequisite:** do not enable `READER_ACCESS_MODE=public` with
    Turnstile (without `READER_BOT_VERIFICATION_BYPASS=1`) in production until
    the browser Turnstile widget on `/` and the cold `/ask` verification
    interstitial (#246) land; until then `GET /ask?q=...` is not gated by
    Turnstile and `/` does not send a token to `/api/select`.
- Verify public-mode smoke checks after deploy: `/access` returns `200`, cited
  `/source/*` pages return `200` with zero model spend (and remain completely
  exempt from per-IP rate limiting and concurrency caps), `/` loads without
  redirecting to `/access`, and operator routes (`/admin`, `/api/collect`)
  return `403`.
- Confirm all public reader POST routes reject payloads over 16 KB (`413`).
- Keep `READER_ACCESS_MODE=disabled` ready as an instant kill switch.

## Managing friend invites

Run `pnpm reader:invites` locally against the production pooled `DATABASE_URL`
(separate from `pnpm mcp:invites`). Only SHA-256 hashes are stored in
PostgreSQL; the plaintext code is printed once.

```sh
# Issue a named invite (optional --limit overrides READER_DEFAULT_DAILY_LIMIT)
DATABASE_URL="<neon-pooled-url>" pnpm reader:invites issue "Alice"
DATABASE_URL="<neon-pooled-url>" pnpm reader:invites issue "Bob" --limit 50

# List invites and current UTC-day usage (never prints codes or hashes)
DATABASE_URL="<neon-pooled-url>" pnpm reader:invites list

# Revoke an invite immediately
DATABASE_URL="<neon-pooled-url>" pnpm reader:invites revoke <invite-uuid>
```

Share issued codes over a private channel and keep them out of shell history,
logs, and Git.

## Instant kill switch

To pause private-preview access immediately with zero database or model spend:

1. Open the Render Web Service **Environment** tab.
2. Set `READER_ACCESS_MODE=disabled` and save/deploy.

All reader routes (`/`, `/ask`, `/api/select`, `/api/ask`, `/api/ask/follow-up`)
immediately return the paused state (`503` on API routes, calm localized notice
on pages), while `/access` keeps returning HTTP `200` for health checks and
cited `/source/*` pages remain readable. Change `READER_ACCESS_MODE` back to
`invite` or `public` to resume.

## Redirecting to a new host

To transition readers from the Render Web Service URL to another host (for
example, `https://klarantwort.app`) without losing the old `.onrender.com`
subdomain:

1. Open the Render Web Service **Environment** tab.
2. Set `REDIRECT_TO_ORIGIN=https://klarantwort.app` and save/deploy.

All reader pages and `/source/*` routes return `301` redirects preserving the
path and query string, and reader API requests return `308` redirects so
methods are preserved without hitting Neon or model APIs. Render health checks
on `/access` (`User-Agent: Render/*`) keep returning HTTP `200`, and operator
routes stay `403`. Leave `REDIRECT_TO_ORIGIN` unset on the destination host.

Once redirected, the Render Web Service can be downgraded to the Free plan (or
later suspended/deleted) without affecting the separate Render Cron Jobs.

## Smoke checks

After deploying to Render:

```sh
URL="https://<your-service>.onrender.com"

curl -fsS -o /dev/null -w '%{http_code}\n' "$URL/access"              # 200
curl -fsS --head -o /dev/null -w '%{http_code}\n' "$URL/access"       # 200
curl -sS -D - -o /dev/null "$URL/"                                    # 302 -> /access
curl -sS -o /dev/null -w '%{http_code}\n' "$URL/admin"                # 403
curl -sS -X POST -o /dev/null -w '%{http_code}\n' "$URL/api/collect"  # 403
```

To verify the container locally without `DATABASE_URL_UNPOOLED` (the
placeholder `127.0.0.1` `DATABASE_URL` below exercises the pre-DB smoke checks;
pass a container-reachable PostgreSQL URL such as `host.docker.internal` if you
also want to unlock an invite inside the container):

```sh
docker build -f Dockerfile.web -t klarantwort-web:local .
docker run --rm -p 10000:10000 \
  -e PORT=10000 \
  -e DATABASE_URL=postgresql://local:local@127.0.0.1:55432/news \
  -e READER_ACCESS_MODE=auto \
  klarantwort-web:local
```

When probing the local container on `127.0.0.1:10000`, pass a non-local `Host`
header so the request gate exercises its deployed-host rules:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:10000/access                                       # 200
curl -fsS --head -o /dev/null -w '%{http_code}\n' http://127.0.0.1:10000/access                                # 200
curl -sS -D - -o /dev/null -H 'Host: preview.example.com' http://127.0.0.1:10000/                              # 302 -> /access
curl -sS -o /dev/null -w '%{http_code}\n' -H 'Host: preview.example.com' http://127.0.0.1:10000/admin          # 403
curl -sS -X POST -o /dev/null -w '%{http_code}\n' -H 'Host: preview.example.com' http://127.0.0.1:10000/api/collect # 403
```
