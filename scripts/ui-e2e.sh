#!/usr/bin/env bash
# Browser tests of the real UI. Prepares a clean sandbox (secrets, fresh local database, production build),
# then lets Playwright start the mock platforms, the Worker and Next.js.
#   npm run test:e2e   (from frontend/)       SCREENSHOTS=1 also refreshes docs/screenshots
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

( cd "$ROOT/backend" && npm run --silent setup:secrets -- --sandbox >/dev/null
  grep -q META_GRAPH_BASE .dev.vars || npm run --silent setup:secrets -- --sandbox
  rm -rf .wrangler
  npx wrangler d1 migrations apply ads-saas-db --local >/dev/null 2>&1 )

cd "$ROOT/frontend"
if [ -z "${SKIP_BUILD:-}" ]; then
  NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=http://localhost:8787 npm run build
fi
exec npx playwright test "$@"
