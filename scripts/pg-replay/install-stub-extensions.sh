#!/usr/bin/env bash
# Installs no-op pg_cron / pg_net extension stubs into a LOCAL Postgres so the
# migrations' `create extension if not exists pg_cron|pg_net` succeed during a
# replay. The cron/net functions themselves come from supabase_stub.sql.
set -euo pipefail
EXT_DIR="$(pg_config --sharedir 2>/dev/null || echo /usr/share/postgresql/16)/extension"
for ext in pg_cron pg_net; do
  sudo tee "$EXT_DIR/$ext.control" >/dev/null <<EOF
comment = 'XOS replay stub for $ext'
default_version = '1.0'
relocatable = false
superuser = true
EOF
  echo "-- stub" | sudo tee "$EXT_DIR/$ext--1.0.sql" >/dev/null
done
echo "stub extensions installed in $EXT_DIR"
