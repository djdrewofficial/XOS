-- =============================================================================
-- PROPOSED / UNAPPLIED — DO NOT APPLY until Drew reviews the draft PR.
-- Development and production share one Supabase project; applying this writes
-- to live schema. Safe apply order: 00276 → 00277 (see handoff doc).
-- =============================================================================
-- SMS consent hardening:
--   * hold_for_review on sms_opt_outs (ambiguous / undated signals)
--   * provider_message_id for idempotent inbound signals
--   * sms_consent_events audit history (one row per applied state change)
--   * apply_sms_opt_signal() with advisory lock (serializes first insert races),
--     STOP-wins on equal timestamps, in-transaction dedupe
-- START never grants marketing permission.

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
do $$ begin
  create policy "staff only" on sms_consent_events
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception
  when undefined_object then
    -- local/replay environments may lack the authenticated role
    null;
end $$;

-- Atomic apply: advisory-lock by phone (covers first-insert races), reject stale
-- signals, STOP wins on equal timestamps, dedupe provider ids inside the txn,
-- write exactly one audit row when state actually changes.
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
  v_new_hold boolean := coalesce(p_hold_for_review, false);
  v_new_opted boolean := p_opted_out;
  v_lock_key bigint;
begin
  if p_phone is null or length(trim(p_phone)) = 0 then
    return jsonb_build_object('applied', false, 'skipped_reason', 'invalid_phone');
  end if;
  if p_signal_at is null then
    return jsonb_build_object('applied', false, 'skipped_reason', 'missing_timestamp');
  end if;

  -- Serialize all writers for this phone, including the first insert (no row yet).
  v_lock_key := hashtextextended(p_phone, 0);
  perform pg_advisory_xact_lock(v_lock_key);

  -- Dedupe inside the locked transaction.
  if p_provider_message_id is not null and exists (
    select 1 from sms_consent_events e where e.provider_message_id = p_provider_message_id
  ) then
    return jsonb_build_object('applied', false, 'skipped_reason', 'duplicate_provider_message');
  end if;

  select * into v_existing from sms_opt_outs where phone = p_phone;
  v_has_existing := found;

  if v_has_existing and v_existing.signal_at is not null then
    if v_existing.signal_at > p_signal_at then
      return jsonb_build_object('applied', false, 'skipped_reason', 'stale_signal');
    end if;
    -- Equal timestamps: STOP / hold wins over START (clear). Never let an older
    -- START race a same-timestamp STOP just because it committed second.
    if v_existing.signal_at = p_signal_at then
      if v_new_opted = false and v_new_hold = false
         and (v_existing.opted_out = true or v_existing.hold_for_review = true) then
        return jsonb_build_object('applied', false, 'skipped_reason', 'stop_wins_tie');
      end if;
      if v_new_opted = v_existing.opted_out
         and v_new_hold = v_existing.hold_for_review then
        return jsonb_build_object('applied', false, 'skipped_reason', 'noop_same_state');
      end if;
    end if;
  end if;

  insert into sms_opt_outs (
    phone, opted_out, hold_for_review, source, reason, signal_at, provider_message_id, updated_at
  ) values (
    p_phone,
    v_new_opted,
    v_new_hold,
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

  -- Audit exactly once for an applied change.
  insert into sms_consent_events (
    phone, old_opted_out, old_hold_for_review, new_opted_out, new_hold_for_review,
    source, reason, provider_message_id, signal_at, received_at
  ) values (
    p_phone,
    case when v_has_existing then v_existing.opted_out else null end,
    case when v_has_existing then v_existing.hold_for_review else null end,
    v_new_opted,
    v_new_hold,
    p_source,
    p_reason,
    p_provider_message_id,
    p_signal_at,
    now()
  );

  return jsonb_build_object('applied', true);
end;
$$;

-- Authorized callers only: service_role (cron / admin client). Not public/anon/authenticated.
revoke all on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) from public;
do $$ begin
  revoke all on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) from anon;
exception when undefined_object then null;
end $$;
do $$ begin
  revoke all on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) from authenticated;
exception when undefined_object then null;
end $$;
do $$ begin
  grant execute on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) to service_role;
exception when undefined_object then
  -- local replay: grant to the current superuser instead
  execute 'grant execute on function apply_sms_opt_signal(text, boolean, boolean, text, text, timestamptz, text) to current_user';
end $$;

comment on function apply_sms_opt_signal is
  'Atomic SMS consent update (advisory-locked per phone). Monotonic on signal_at; STOP wins ties; idempotent on provider_message_id. START clears suppression only — never grants marketing. service_role only.';
