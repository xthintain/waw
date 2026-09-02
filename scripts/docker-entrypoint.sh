#!/bin/sh
set -e
if [ "${SKIP_PRISMA_PUSH:-0}" != "1" ] && [ -f prisma/schema.prisma ]; then
  echo "[entrypoint] prisma db push"
  if [ -x node_modules/.bin/prisma ]; then
    node_modules/.bin/prisma db push --skip-generate --schema=prisma/schema.prisma
  else
    echo "[entrypoint] prisma CLI missing; skip db push" >&2
  fi
fi
exec node dist/main.js
