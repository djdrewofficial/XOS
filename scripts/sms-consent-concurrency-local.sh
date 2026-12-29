#!/usr/bin/env bash
# Isolated local Postgres concurrency check for apply_sms_opt_signal.
# Never targets Supabase. Disposable DB only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="${XOS_CONSENT_TEST_DB:-xos_consent_test}"

case "$DB" in
  postgres|template0|template1) echo "refusing $DB" >&2; exit 2 ;;
esac
if [[ "${PGHOST:-}" == *supabase* ]]; then
  echo "refusing Supabase host" >&2
  exit 2
fi

export PGUSER="${PGUSER:-postgres}"
export PGHOST="${PGHOST:-/var/run/postgresql}"

psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "drop database if exists \"$DB\" with (force)"
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "create database \"$DB\""

psql -X -q -v ON_ERROR_STOP=1 -d "$DB" <<'SQL'
create table sms_opt_outs (
  phone text primary key,
  opted_out boolean not null default true,
  source text,
  reason text,
  signal_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create or replace function xos_is_staff() returns boolean language sql as $$ select true $$;
SQL

psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f "$ROOT/supabase/migrations/00276_sms_consent_hardening.sql"

psql -X -q -v ON_ERROR_STOP=1 -d "$DB" <<'SQL'
-- Concurrent-first-insert simulation (serialized by advisory lock): older START then newer STOP.
select apply_sms_opt_signal('+13055551001', false, false, 'inbound_start', 'START', '2026-07-01T10:00:00Z'::timestamptz, 'msg-start-1');
select apply_sms_opt_signal('+13055551001', true, false, 'inbound_stop', 'STOP', '2026-07-01T11:00:00Z'::timestamptz, 'msg-stop-1');
do $$ begin
  if (select opted_out from sms_opt_outs where phone = '+13055551001') is not true then
    raise exception 'STOP must win over earlier START';
  end if;
end $$;

-- Equal timestamps: STOP then START (START skipped).
select apply_sms_opt_signal('+13055551002', true, false, 'inbound_stop', 'STOP', '2026-07-01T12:00:00Z'::timestamptz, 'msg-tie-stop');
select apply_sms_opt_signal('+13055551002', false, false, 'inbound_start', 'START', '2026-07-01T12:00:00Z'::timestamptz, 'msg-tie-start');
do $$ begin
  if (select opted_out from sms_opt_outs where phone = '+13055551002') is not true then
    raise exception 'STOP wins equal-timestamp tie';
  end if;
end $$;

-- Equal timestamps reverse arrival: START first, then STOP same time replaces.
select apply_sms_opt_signal('+13055551003', false, false, 'inbound_start', 'START', '2026-07-01T13:00:00Z'::timestamptz, 'msg-tie2-start');
select apply_sms_opt_signal('+13055551003', true, false, 'inbound_stop', 'STOP', '2026-07-01T13:00:00Z'::timestamptz, 'msg-tie2-stop');
do $$ begin
  if (select opted_out from sms_opt_outs where phone = '+13055551003') is not true then
    raise exception 'same-time STOP must replace START';
  end if;
end $$;

-- Duplicate provider message id → one audit row, state unchanged by dup.
select apply_sms_opt_signal('+13055551004', true, false, 'inbound_stop', 'STOP', '2026-07-01T14:00:00Z'::timestamptz, 'msg-dup');
select apply_sms_opt_signal('+13055551004', false, false, 'inbound_start', 'START', '2026-07-01T15:00:00Z'::timestamptz, 'msg-dup');
do $$
declare n int;
begin
  select count(*) into n from sms_consent_events where provider_message_id = 'msg-dup';
  if n <> 1 then raise exception 'expected 1 audit row for dup provider id, got %', n; end if;
  if (select opted_out from sms_opt_outs where phone = '+13055551004') is not true then
    raise exception 'dup START must not clear STOP';
  end if;
end $$;

-- Parallel session race: two connections first-insert same phone.
SQL

# True parallel first-insert race with two psql sessions
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -c "truncate sms_opt_outs, sms_consent_events restart identity" >/dev/null
(
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -c "select apply_sms_opt_signal('+13055551999', false, false, 'inbound_start', 'START', '2026-07-01T09:00:00Z'::timestamptz, 'race-start');" &
  psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -c "select apply_sms_opt_signal('+13055551999', true, false, 'inbound_stop', 'STOP', '2026-07-01T10:00:00Z'::timestamptz, 'race-stop');" &
  wait
)
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" <<'SQL'
do $$
declare r sms_opt_outs%rowtype;
begin
  select * into r from sms_opt_outs where phone = '+13055551999';
  if not found then raise exception 'race left no row'; end if;
  -- Newer STOP must win; if START somehow had a later wall clock it would still lose on signal_at.
  if r.signal_at < '2026-07-01T10:00:00Z'::timestamptz and r.opted_out is not true then
    raise exception 'unexpected race outcome: % %', r.opted_out, r.signal_at;
  end if;
  if r.signal_at = '2026-07-01T10:00:00Z'::timestamptz and r.opted_out is not true then
    raise exception 'newer STOP lost the race';
  end if;
end $$;
SQL

psql -X -q -d postgres -c "drop database if exists \"$DB\" with (force)" >/dev/null
echo "sms-consent-concurrency-local: PASS"
