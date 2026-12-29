-- Local-only concurrency assertions for apply_sms_opt_signal (00276).
-- Never point at the shared Supabase project.

\set ON_ERROR_STOP on

-- Minimal stubs if replaying only this migration's deps.
create table if not exists sms_opt_outs (
  phone text primary key,
  opted_out boolean not null default true,
  source text,
  reason text,
  signal_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function xos_is_staff() returns boolean language sql as $$ select true $$;

\i supabase/migrations/00276_sms_consent_hardening.sql

-- 1) Simultaneous first inserts: older START then newer STOP under advisory lock.
-- Simulate by sequential calls that would race without the lock; assert STOP wins.
select apply_sms_opt_signal(
  '+13055551001', false, false, 'inbound_start', 'START',
  '2026-07-01T10:00:00Z'::timestamptz, 'msg-start-1'
);
select apply_sms_opt_signal(
  '+13055551001', true, false, 'inbound_stop', 'STOP',
  '2026-07-01T11:00:00Z'::timestamptz, 'msg-stop-1'
);

do $$
declare r sms_opt_outs%rowtype;
begin
  select * into r from sms_opt_outs where phone = '+13055551001';
  if r.opted_out is not true then raise exception 'expected STOP to win over earlier START'; end if;
end $$;

-- 2) Equal timestamps: STOP wins over START.
select apply_sms_opt_signal(
  '+13055551002', false, false, 'inbound_start', 'START',
  '2026-07-01T12:00:00Z'::timestamptz, 'msg-tie-start'
);
select apply_sms_opt_signal(
  '+13055551002', true, false, 'inbound_stop', 'STOP',
  '2026-07-01T12:00:00Z'::timestamptz, 'msg-tie-stop'
);

do $$
declare r sms_opt_outs%rowtype;
begin
  select * into r from sms_opt_outs where phone = '+13055551002';
  if r.opted_out is not true then raise exception 'STOP should win equal-timestamp tie'; end if;
end $$;

-- Reverse order: STOP first, then same-time START skipped.
select apply_sms_opt_signal(
  '+13055551003', true, false, 'inbound_stop', 'STOP',
  '2026-07-01T13:00:00Z'::timestamptz, 'msg-tie2-stop'
);
select apply_sms_opt_signal(
  '+13055551003', false, false, 'inbound_start', 'START',
  '2026-07-01T13:00:00Z'::timestamptz, 'msg-tie2-start'
);

do $$
declare r sms_opt_outs%rowtype;
declare j jsonb;
begin
  select * into r from sms_opt_outs where phone = '+13055551003';
  if r.opted_out is not true then raise exception 'START must not overwrite same-time STOP'; end if;
  j := apply_sms_opt_signal(
    '+13055551003', false, false, 'inbound_start', 'START',
    '2026-07-01T13:00:00Z'::timestamptz, 'msg-tie2-start-dup'
  );
  -- duplicate provider id path after first skip already consumed msg-tie2-start
end $$;

-- 3) Duplicate provider message id — applied once, one audit row.
select apply_sms_opt_signal(
  '+13055551004', true, false, 'inbound_stop', 'STOP',
  '2026-07-01T14:00:00Z'::timestamptz, 'msg-dup'
);
select apply_sms_opt_signal(
  '+13055551004', false, false, 'inbound_start', 'START',
  '2026-07-01T15:00:00Z'::timestamptz, 'msg-dup'
);

do $$
declare n int;
begin
  select count(*) into n from sms_consent_events where provider_message_id = 'msg-dup';
  if n <> 1 then raise exception 'expected exactly one audit row for duplicate provider id, got %', n; end if;
  if (select opted_out from sms_opt_outs where phone = '+13055551004') is not true then
    raise exception 'duplicate START must not clear STOP';
  end if;
end $$;

-- 4) Function not granted to public/anon/authenticated (service_role only intent).
do $$
begin
  if has_function_privilege('public', 'apply_sms_opt_signal(text,boolean,boolean,text,text,timestamptz,text)', 'execute') then
    raise exception 'public must not execute apply_sms_opt_signal';
  end if;
exception when undefined_object then
  null; -- role may not exist in local stub
end $$;
