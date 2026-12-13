#!/usr/bin/env bash
# Schema drift gate for the Rust migration (Batch 1).
#
# 1. Fixture freshness: regenerate both DDL fixtures from the Prisma datamodels
#    and diff them against the checked-in files. No database is contacted.
# 2. Live zero-drift: when WAW_RUST_TEST_DATABASE_URL (or TEST_DATABASE_URL)
#    is set, compare each live database against its datamodel with
#    `prisma migrate diff --exit-code`. Skipped otherwise.
#
# The database URL is never printed. Prisma exits 2 when it finds drift.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
FIXTURES="$ROOT/docx/fixtures/schema"
AUTH_DIR="$ROOT/services/auth-service"
AGENT_DIR="$ROOT/services/agent-service"
PRISMA_AUTH="$AUTH_DIR/node_modules/.bin/prisma"
PRISMA_AGENT="$AGENT_DIR/node_modules/.bin/prisma"

# Datasource-only placeholder; `migrate diff --from-empty` does not connect.
DUMMY_URL='postgresql://prisma:prisma@127.0.0.1:5432/prisma?schema=auth'

for binary in "$PRISMA_AUTH" "$PRISMA_AGENT"; do
  if [ ! -x "$binary" ]; then
    echo "missing $binary; run pnpm install first" >&2
    exit 1
  fi
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

status=0

echo "== fixture freshness =="
(
  cd "$AUTH_DIR"
  DATABASE_URL="$DUMMY_URL" "$PRISMA_AUTH" migrate diff \
    --from-empty \
    --to-schema-datamodel prisma/schema.prisma \
    --script
) > "$tmp/auth.sql"
(
  cd "$AGENT_DIR"
  DATABASE_URL="$DUMMY_URL" "$PRISMA_AGENT" migrate diff \
    --from-empty \
    --to-schema-datamodel prisma/schema.prisma \
    --script
) > "$tmp/waw.sql"

if diff -u "$FIXTURES/auth.sql" "$tmp/auth.sql"; then
  echo "auth.sql: up to date"
else
  echo "auth.sql: STALE (regenerate with the command in docx/fixtures/schema/README.md)" >&2
  status=1
fi

if diff -u "$FIXTURES/waw.sql" "$tmp/waw.sql"; then
  echo "waw.sql: up to date"
else
  echo "waw.sql: STALE (regenerate with the command in docx/fixtures/schema/README.md)" >&2
  status=1
fi

echo "== live zero-drift =="
db_url="${WAW_RUST_TEST_DATABASE_URL:-${TEST_DATABASE_URL:-}}"
if [ -z "$db_url" ]; then
  echo "skipped: set WAW_RUST_TEST_DATABASE_URL or TEST_DATABASE_URL to enable"
else
  echo "running against the configured database (URL not echoed)"
  # For auth-service, the URL's ?schema= selects which schema is compared;
  # point it at the schema that holds "User" (auth or public).
  if (cd "$AUTH_DIR" && DATABASE_URL="$db_url" "$PRISMA_AUTH" migrate diff \
        --from-schema-datasource prisma/schema.prisma \
        --to-schema-datamodel prisma/schema.prisma \
        --exit-code); then
    echo "auth-service live schema: no drift"
  else
    code=$?
    echo "auth-service live schema: drift or error (prisma exit $code)" >&2
    status=1
  fi

  if (cd "$AGENT_DIR" && DATABASE_URL="$db_url" "$PRISMA_AGENT" migrate diff \
        --from-schema-datasource prisma/schema.prisma \
        --to-schema-datamodel prisma/schema.prisma \
        --exit-code); then
    echo "agent-service live schema: no drift"
  else
    code=$?
    echo "agent-service live schema: drift or error (prisma exit $code)" >&2
    status=1
  fi
fi

exit "$status"
