#!/usr/bin/env bash
# One command for the whole app in SANDBOX mode: the mock ad platforms + Claude API, the Worker
# (wrangler dev) and the Next.js dev server. Nothing here talks to a real ad account.
#   npm run dev           (from the repo root)        Ctrl-C stops everything
# Then open http://localhost:3000
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

[ -d backend/node_modules ] || (cd backend && npm ci)
[ -d frontend/node_modules ] || (cd frontend && npm ci)

# Secrets (random, git-ignored) + the sandbox block, local database, frontend env
( cd backend && npm run --silent setup:secrets -- --sandbox
  grep -q META_GRAPH_BASE .dev.vars || npm run --silent setup:secrets -- --sandbox
  npx wrangler d1 migrations apply ads-saas-db --local >/dev/null )
[ -f frontend/.env.local ] || cp frontend/.env.example frontend/.env.local

PIDS=()

# npx / npm start the real server as a child, so stopping only the parent would leave orphans behind
kill_tree() {
  local pid=$1 child
  for child in $(pgrep -P "$pid" 2>/dev/null); do kill_tree "$child"; done
  kill "$pid" 2>/dev/null || true
}
cleanup() {
  trap - INT TERM EXIT
  for pid in "${PIDS[@]:-}"; do kill_tree "$pid"; done
}
trap cleanup INT TERM EXIT

( cd backend && exec node scripts/mock-platforms.mjs ) & PIDS+=($!)
( cd backend && exec npx wrangler dev --port 8787 ) & PIDS+=($!)
( cd frontend && exec npm run dev ) & PIDS+=($!)

echo
echo "  App:   http://localhost:3000   (sign up, then connect the sandbox platforms)"
echo "  API:   http://localhost:8787/health"
echo "  Mock:  http://localhost:9100/__state"
echo
wait
