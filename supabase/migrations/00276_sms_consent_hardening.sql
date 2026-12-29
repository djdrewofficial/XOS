-- =============================================================================
-- PROPOSED / UNAPPLIED — DO NOT APPLY until Drew reviews the draft PR.
-- Development and production share one Supabase project; applying this writes
-- to live schema. Safe apply order: 00276 → 00277 (see handoff doc).
-- =============================================================================
-- SMS consent hardening:
--   * hold_for_review on sms_opt_outs (ambiguous language blocks automation)
--   * provider_message_id for idempotent inbound signals
--   * sms_consent_events audit history
--   * apply_sms_opt_signal() atomic conditional upsert with row lock
-- START never grants marketing permission (marketing stays on
-- sms_marketing_consent_events / clients.sms_opt_in).

-- Current-state columns
alter table sms_opt_outs
  add column if not exists hold_for_review boolean not null default false;

alter table sms_opt_outs
  add column if not exists provider_message_id text;

create index if not exists sms_opt_outs_hold_idx
  on sms_opt_outs (hold_for_review)
  where hold_for_review = true;

create unique index if not exists sms_opt_outs_provider_msg_uidx
  on sms_opt_outs (provider_message_id)
  where provider_message_id is not null;

-- Audit history — every consent change (applied or skipped duplicates still
-- leave a trail only when applied; skips are returned by the RPC).
create table if not exists sms_consent_events (
  id bigserial primary key,
  phone text not null,
  old_opted_out boolean,
  old_hold_for_review boolean,
  new_opted_out boolean not null,
  new_hold_for_review boolean not null default false,
  source text,
  reason text,
  provider_message_id text,
  signal_at timestamptz not null,
  received_at timestamptz not null default now()
);

create index if not exists sms_consent_events_phone_idx
  on sms_consent_events (phone, received_at desc);

create unique index if not exists sms_consent_events_provider_msg_uidx
  on sms_consent_events (provider_message_id)
  where provider_message_id is not null;

alter table sms_consent_events enable row level security;
drop policy if exists "staff only" on sms_consent_events;
create policy "staff only" on sms_consent_events
  for all to authenticated using (xos_is_staff()) with check (xos_is_staff());

-- Atomic apply: lock phone row, reject stale / duplicate signals, write audit.
create or replace function apply_sms_opt_signal(
  p_phone text,
  p_opted_out boolean,
  p_hold_for_review boolean,
  p_source text,
  p_reason text,
  p_signal_at timestamptz,
  p_provider_message_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing sms_opt_outs%rowtype;
  v_has_existing boolean := false;
begin
  if p_phone is null or length(trim(p_phone)) = 0 then
    return jsonb_build_object('applied', false, 'skipped_reason', 'invalid_phone');
  end if;
  if p_signal_at is null then
    return jsonb_build_object('applied', false, 'skipped_reason', 'missing_timestamp');
  end if;

  if p_provider_message_id is not null and exists (
    select 1 from sms_consent_events e where e.provider_message_id = p_provider_message_id
  ) then
    return jsonb_build_object('applied', false, 'skipped_reason', 'duplicate_provider_message');
  end if;

  select * into v_existing from sms_opt_outs where phone = p_phone for update;
  v_has_existing := found;

  if v_has_existing and v_existing.signal_at is not null
     and v_existing.signal_at >= p_signal_at then
    return jsonb_build_object('applied', false, 'skipped_reason', 'stale_signal');
  end if;

  insert into sms_opt_outs (
    phone, opted_out, hold_for_review, source, reason, signal_at, provider_message_id, updated_at
  ) values (
    p_phone,
    p_opted_out,
    coalesce(p_hold_for_review, false),
    p_source,
    p_reason,
    p_signal_at,
    p_provider_message_id,
    now()
  )
  on conflict (phone) do update set
    opted_out = excluded.opted_out,
    hold_for_review = excluded.hold_for_review,
    source = excluded.source,
    reason = excluded.reason,
    signal_at = excluded.signal_at,
    provider_message_id = excluded.provider_message_id,
    updated_at = now();

  insert into sms_consent_events (
    phone, old_opted_out, old_hold_for_review, new_opted_out, new_hold_for_review,
    source, reason, provider_message_id, signal_at, received_at
  ) values (
    p_phone,
    case when v_has_existing then v_existing.opted_out else null end,
    case when v_has_existing then v_existing.hold_for_review else null end,
    p_opted_out,
    coalesce(p_hold_for_review, false),
    p_source,
    p_reason,
    p_provider_message_id,
    p_signal_at,
    now()
  );

  return jsonb_build_object('applied', true);
end;
$$;

revoke all on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) from public;
grant execute on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) to authenticated;
grant execute on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) to service_role;

comment on function apply_sms_opt_signal is
  'Atomic SMS consent update. Monotonic on signal_at; idempotent on provider_message_id. START clears suppression only — never grants marketing.';
