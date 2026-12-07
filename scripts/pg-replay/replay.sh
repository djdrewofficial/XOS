#!/usr/bin/env bash
# Replay every supabase/migrations/*.sql file, in order, onto a FRESH local
# Postgres database, then run the SQL assertion files given as arguments.
#
#   PGHOST/PGUSER/PGPORT select the server (needs a superuser).
#   XOS_REPLAY_DB names the throwaway database (dropped and recreated).
#
# Local/CI only. Never point this at the shared Supabase database.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="${XOS_REPLAY_DB:-xos_replay}"

case "$DB" in
  postgres|template0|template1) echo "refusing to use database $DB" >&2; exit 2 ;;
esac
if [[ "${PGHOST:-}" == *supabase* ]]; then
  echo "refusing to run against a Supabase host" >&2
  exit 2
fi

psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "drop database if exists \"$DB\" with (force)"
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "create database \"$DB\""

run() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" --single-transaction -f "$1" >/dev/null
}

run "$ROOT/scripts/pg-replay/supabase_stub.sql"

count=0
relaxed=()
for f in "$ROOT"/supabase/migrations/*.sql; do
  fixture="$ROOT/scripts/pg-replay/fixtures/$(basename "$f")"
  # Rows that exist only in production (seeded by hand) and that a later
  # migration assumes are present.
  if [[ -f "$fixture" ]]; then run "$fixture"; fi
  rm -f /tmp/xos-replay-err2.txt
  if ! run "$f" 2>/tmp/xos-replay-err.txt; then
    # Data-import migrations reference rows that only exist in production.
    # Retry those (and only those) with FK triggers off; DDL is still checked.
    if grep -q "violates foreign key constraint" /tmp/xos-replay-err.txt &&
       PGOPTIONS="-c session_replication_role=replica" run "$f" 2>/tmp/xos-replay-err2.txt; then
      relaxed+=("$(basename "$f")")
    else
      echo "FAILED applying $(basename "$f"):" >&2
      cat /tmp/xos-replay-err.txt >&2; [[ -f /tmp/xos-replay-err2.txt ]] && cat /tmp/xos-replay-err2.txt >&2
      exit 1
    fi
  fi
  count=$((count + 1))
done
echo "applied $count migrations to $DB"
if ((${#relaxed[@]})); then
  echo "FK-relaxed (prod-only seed rows missing): ${relaxed[*]}"
fi

for t in "$@"; do
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$t"
  echo "passed $(basename "$t")"
done
