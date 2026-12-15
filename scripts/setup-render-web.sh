#!/usr/bin/env bash
#
# Interactive setup wizard for deploying Klarantwort as a Render Docker Web Service.

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3); RED=$(tput setaf 1)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""; RED=""
fi

TOTAL_STAGES=7
_STAGE_INDEX=0
SKIPPED=()

_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1; then tput clear; else printf '\033[2J\033[3J\033[H'; fi
}

banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  You drive the browser; this wizard walks through each Render setting,\n' "$DIM"
  printf '  smoke-checks the live URL, and optionally issues your first invite.\n'
  printf '  Values stay in memory only (nothing is written to .env). Stop any time with Ctrl-C.%s\n' "$RESET"
  pause "Ready to start?"
}

stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else warn "couldn't open a browser; visit it manually: $url"; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

ask() {
  local key="$1" prompt="$2" input=""
  printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  read -r input || true
  printf -v "$key" '%s' "$input"
}

ask_secret() {
  local key="$1" prompt="$2" input=""
  printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  read -rs input || true
  printf '\n'
  printf -v "$key" '%s' "$input"
}

finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

banner "Klarantwort · Render Web Service setup"

# ── Stage 1: Create the Render Web Service ────────────────────────────────
stage "Render: create Web Service from repository"
say "Create a dedicated Docker Web Service for Klarantwort's Next.js app."
open_url "https://dashboard.render.com/web/new"
step "Select repository rotimi-babalola/news-intelligenz and branch main."
step "Name the service (e.g. klarantwort-web) and pick the region matching Neon/R2 (e.g. Frankfurt)."
step "Set Language / Runtime to Docker."
step "Under Build & Deploy (or Advanced), set Dockerfile Path to ./Dockerfile.web."
step "Leave Docker Command empty so the container starts Next.js directly on 0.0.0.0 and Render's PORT."
note "Do not use Dockerfile.cron here — Dockerfile.web omits Python/PyMuPDF and skips boot migrations."
pause "Press Enter once the Web Service form is filled in (do not deploy yet)..."

# ── Stage 2: Health check and migration ownership ─────────────────────────
stage "Render: set /access health check"
say "Render polls the health check path on deploy and during runtime."
step "Open Advanced in the Render Web Service form and set Health Check Path to /access."
note "/access returns HTTP 200 for GET and HEAD with zero database or model spend."
step "Confirm GitHub Actions secret PRODUCTION_DATABASE_URL_UNPOOLED is set for .github/workflows/migrate.yml."
note "Schema migrations run in GitHub Actions via Neon's direct URL, never on web container startup."
pause "Press Enter once /access is set as the Health Check Path..."

# ── Stage 3: Database environment variable ────────────────────────────────
stage "Render: enter database environment variable"
say "In Render's Environment Variables section, add your Neon pooled database URL:"
step "DATABASE_URL = Neon pooled connection string (hostname includes -pooler)"
note "Do NOT set DATABASE_URL_UNPOOLED or R2_* variables on the Render Web Service."
note "Migrations run via GitHub Actions; Cloudflare R2 credentials stay on the cron document worker only."
note "Enter secrets directly in Render; the prompt below keeps your pooled URL in memory only (never echoed or written to .env) so Stage 7 can issue your first invite."
ask_secret PROD_DATABASE_URL "Paste your Neon pooled DATABASE_URL (or press Enter to skip CLI invite in Stage 7):"
pause "Press Enter once DATABASE_URL is entered in Render..."

# ── Stage 4: Embedding and explainer provider variables ───────────────────
stage "Render: enter embedding and explainer variables"
say "Add the embedding and explainer provider settings in Render's Environment Variables section:"
step "Embeddings (must match the indexed corpus):"
note "  EMBEDDING_API_FORMAT=openai"
note "  EMBEDDING_MODEL=text-embedding-3-small"
note "  EMBEDDING_API_KEY=<provider key>  (or OPENAI_API_KEY for the default OpenAI endpoint)"
note "  Optional: EMBEDDING_BASE_URL, EMBEDDING_INDEX_ID"
step "Explainer:"
note "  EXPLAIN_MODEL=<model name>"
note "  EXPLAIN_BASE_URL=<OpenAI-compatible base URL>"
note "  EXPLAIN_API_KEY=<provider key>"
note "  Optional: EXPLAIN_FAST_MODEL"
pause "Press Enter once embedding and explainer variables are entered..."

# ── Stage 5: Private-preview limits and deploy ────────────────────────────
stage "Render: set private-preview limits and deploy"
say "Add the private-preview access gate and usage-cap variables in Render:"
step "READER_ACCESS_MODE=invite"
step "READER_DEFAULT_DAILY_LIMIT=30"
step "READER_GLOBAL_DAILY_LIMIT=150"
step "READER_BURST_LIMIT_PER_MINUTE=10"
note "Optional: READER_PUBLIC_ORIGIN (set only if you want a fixed canonical redirect origin)."
note "Kill switch: set READER_ACCESS_MODE=disabled in Render at any time to pause reader routes immediately."
step "Click Deploy Web Service and wait until Render reports Live and /access passes."
pause "Press Enter once the Render Web Service is Live..."

# ── Stage 6: Live URL smoke check ─────────────────────────────────────────
stage "Verify live URL access gate and operator block"
say "We'll check /access health, unauthenticated / redirect, and operator 403s against your live URL."
ask RENDER_WEB_URL "Paste the deployed Render URL (e.g. https://klarantwort-web.onrender.com):"
RENDER_WEB_URL="${RENDER_WEB_URL%/}"

if [[ -z "$RENDER_WEB_URL" || ! "$RENDER_WEB_URL" =~ ^https?:// ]]; then
  warn "Skipping live URL smoke check (no valid http(s) URL entered)."
  SKIPPED+=("Verify live URL: GET/HEAD /access=200, GET / -> 302 /access, GET /admin & POST /api/collect -> 403")
elif ! command -v curl >/dev/null 2>&1; then
  warn "curl is not installed; skipping automated smoke check."
  SKIPPED+=("Run live URL smoke check against $RENDER_WEB_URL")
else
  check_status() {
    local label="$1" method="$2" path="$3" expected="$4" code
    local curl_method_args=(-X "$method")
    [[ "$method" == "HEAD" ]] && curl_method_args=(--head)
    code=$(curl -sS --max-time 20 "${curl_method_args[@]}" -o /dev/null -w '%{http_code}' "${RENDER_WEB_URL}${path}" || true)
    code="${code:-000}"
    if [[ "$code" == "$expected" ]]; then
      printf '  %s✓%s %s %s → %s\n' "$GREEN" "$RESET" "$method" "$path" "$code"
      return 0
    fi
    warn "$label failed: $method $path returned HTTP $code (expected $expected)"
    SKIPPED+=("Live smoke check failed: $method $path returned $code (expected $expected)")
    return 1
  }

  check_status "Health check GET" "GET" "/access" "200" || true
  check_status "Health check HEAD" "HEAD" "/access" "200" || true

  root_headers=$(curl -sS --max-time 20 -D - -o /dev/null "${RENDER_WEB_URL}/" || true)
  root_status=$(printf '%s\n' "$root_headers" | awk 'NR==1 {sub(/\r$/, "", $2); print $2}')
  root_location=$(printf '%s\n' "$root_headers" | awk 'tolower($1)=="location:" {sub(/\r$/, "", $2); print $2; exit}')
  if [[ "$root_status" == "302" && "$root_location" == *"/access"* ]]; then
    printf '  %s✓%s GET / → 302 (%s)\n' "$GREEN" "$RESET" "$root_location"
  else
    warn "Unauthenticated GET / returned HTTP ${root_status:-000} Location=${root_location:-none} (expected 302 → /access)"
    SKIPPED+=("Verify GET ${RENDER_WEB_URL}/ redirects 302 to /access")
  fi

  check_status "Operator page blocked" "GET" "/admin" "403" || true
  check_status "Operator API blocked" "POST" "/api/collect" "403" || true
fi
pause "Press Enter to continue to issuing the first friend invite..."

# ── Stage 7: Issue the first friend invite code ───────────────────────────
stage "Issue the first friend invite code"
say "Each friend gets an individual, revocable invite code stored only as a SHA-256 hash in PostgreSQL."
note "The plaintext code is shown once. Share it over a private channel and keep it out of logs and git."

ask FIRST_INVITE_LABEL "Friend label for the first invite (e.g. Alice; leave blank to skip):"
if [[ -z "${FIRST_INVITE_LABEL:-}" ]]; then
  warn "Skipped issuing an invite."
  SKIPPED+=("Issue first invite: DATABASE_URL=<pooled-url> pnpm reader:invites issue \"<Friend Name>\"")
elif [[ -z "${PROD_DATABASE_URL:-}" ]]; then
  warn "No production DATABASE_URL was captured in Stage 3; skipping CLI invite creation."
  SKIPPED+=("Issue first invite: DATABASE_URL=<pooled-url> pnpm reader:invites issue \"$FIRST_INVITE_LABEL\"")
elif ! command -v pnpm >/dev/null 2>&1; then
  warn "pnpm is not available on PATH; skipping CLI invite creation."
  SKIPPED+=("Issue first invite: DATABASE_URL=<pooled-url> pnpm reader:invites issue \"$FIRST_INVITE_LABEL\"")
else
  ask FIRST_INVITE_LIMIT "Optional per-invite daily question limit (press Enter for default 30):"
  if [[ -n "${FIRST_INVITE_LIMIT:-}" && ! "$FIRST_INVITE_LIMIT" =~ ^[1-9][0-9]*$ ]]; then
    warn "Daily limit must be a positive integer; skipping CLI invite creation."
    SKIPPED+=("Issue first invite: DATABASE_URL=<pooled-url> pnpm reader:invites issue \"$FIRST_INVITE_LABEL\"")
  elif confirm "Create invite \"$FIRST_INVITE_LABEL\" in the production database now?"; then
    invite_args=(issue "$FIRST_INVITE_LABEL")
    retry_cmd="DATABASE_URL=<pooled-url> pnpm reader:invites issue \"$FIRST_INVITE_LABEL\""
    if [[ -n "${FIRST_INVITE_LIMIT:-}" ]]; then
      invite_args+=(--limit "$FIRST_INVITE_LIMIT")
      retry_cmd="$retry_cmd --limit $FIRST_INVITE_LIMIT"
    fi
    if ! DATABASE_URL="$PROD_DATABASE_URL" pnpm reader:invites "${invite_args[@]}"; then
      warn "pnpm reader:invites issue failed; retry manually."
      SKIPPED+=("Retry: $retry_cmd")
    fi
    note "List invites:  DATABASE_URL=<pooled-url> pnpm reader:invites list"
    note "Revoke invite: DATABASE_URL=<pooled-url> pnpm reader:invites revoke <id>"
    note "Kill switch:   set READER_ACCESS_MODE=disabled in Render Environment Variables"
  else
    warn "Invite creation declined."
    SKIPPED+=("Issue first invite: DATABASE_URL=<pooled-url> pnpm reader:invites issue \"$FIRST_INVITE_LABEL\"")
  fi
fi
pause "Press Enter to view the closing summary..."

finish
