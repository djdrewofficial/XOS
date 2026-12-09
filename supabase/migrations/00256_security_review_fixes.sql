-- 00256 — Security review fixes (Dec 2026 review, docs/security-review-2026-12.md).
--
-- Idempotent: every statement is CREATE OR REPLACE / DROP ... IF EXISTS /
-- ADD COLUMN IF NOT EXISTS / ON CONFLICT DO NOTHING, and function patches skip
-- when already applied. Drops no table, column or row.
--
-- Rollback notes are in the PR body and docs/security-review-2026-12.md §Rollback.
--
-- Remember: xos_sees_all_events() is `not xos_is_field_staff()`, which is TRUE
-- for couples and guests. It is only safe as a RESTRICTIVE filter layered on a
-- permissive staff check (xos_is_staff()), never paired with `using (true)`.

-- ---------------------------------------------------------------------------
-- Preflight. Prod function bodies have drifted ahead of the repo before
-- (00195, 00199, 00237). These functions are replaced wholesale below, so a
-- body that is neither the repo version (00001–00254) nor this migration's
-- version would be silently overwritten. Stop instead; compare
-- pg_get_functiondef() with the repo and fold the prod-only change in first.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_md5 text;
begin
  for r in
    select * from (values
      ('public.run_payment_reminders()',            'bb0a05c00717eb321e909722e7119ad6', 'd13a1d5b424a4a55a9d333c31d4cb47e'),
      ('public.xos_effective_hourly_rate(uuid)',    '5f8c46799ab51d6175539aa578b6a64a', '04cc03e31bec1eb3540200c19f372c74'),
      ('public.xos_employees_field_guard()',        '9e7e020cc1a92bf018c52b2427d3ac17', '741cb56b16443432d6aff6735972057c'),
      ('public.xos_punch_hours(uuid)',              '3d15473a5b0dd3e5fabef3afa431d19c', '8c198635461aacff9e5b22059d435459'),
      ('public.xos_user_is_host(uuid,uuid)',        'ad0264fd9c725fd9132a6557fb57d873', 'dcc9d05accf7eeab95d4871a9dda4b9e')
    ) as t(fn, before_md5, after_md5)
  loop
    select md5(regexp_replace(btrim(p.prosrc), '\s+', ' ', 'g')) into v_md5
    from pg_proc p where p.oid = to_regprocedure(r.fn);
    if v_md5 is null then
      raise exception '00256 preflight: % is missing', r.fn;
    end if;
    if v_md5 not in (r.before_md5, r.after_md5) then
      raise exception '00256 preflight: % differs from the repo (md5 %). Reconcile before applying.', r.fn, v_md5;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 0. Helper: is the caller a master admin?
--    An employee row with permission_tier = 'master_admin', or a staff account
--    with no employee row at all (the owner/break-glass login — the same
--    reading xos_current_tier() has always used). Field-staff tiers (NULL,
--    employee, marketing) are never master.
-- ---------------------------------------------------------------------------
create or replace function public.xos_is_master()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select e.permission_tier
    from employees e
    where e.auth_user_id = auth.uid()
       or e.id in (select a.employee_id from accounts a
                   where a.auth_user_id = auth.uid() and a.account_type = 'staff')
  )
  select auth.uid() is not null and (
    exists (select 1 from me where permission_tier = 'master_admin')
    or (
      not exists (select 1 from me)
      and exists (select 1 from accounts a where a.auth_user_id = auth.uid() and a.account_type = 'staff')
    )
  );
$$;
revoke all on function public.xos_is_master() from public, anon;
grant execute on function public.xos_is_master() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. C1 — time clock tables were `authenticated full access using (true)`.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['time_clock_settings', 'time_punches', 'time_punch_edits'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "authenticated full access" on public.%I', t);
    execute format('drop policy if exists "staff only" on public.%I', t);
    execute format(
      'create policy "staff only" on public.%I for all to authenticated using (public.xos_is_staff()) with check (public.xos_is_staff())',
      t);
  end loop;
end $$;

-- The old settings restrictive policy was `using (xos_sees_all_events() or true)`,
-- which let field staff DELETE the settings row. Reads stay open to all staff;
-- writes are office-only.
do $$
begin
  if to_regclass('public.time_clock_settings') is null then return; end if;
  drop policy if exists "field staff scope" on public.time_clock_settings;
  drop policy if exists "field staff scope ins" on public.time_clock_settings;
  drop policy if exists "field staff scope upd" on public.time_clock_settings;
  drop policy if exists "field staff scope del" on public.time_clock_settings;
  create policy "field staff scope ins" on public.time_clock_settings
    as restrictive for insert to authenticated with check (public.xos_sees_all_events());
  create policy "field staff scope upd" on public.time_clock_settings
    as restrictive for update to authenticated
    using (public.xos_sees_all_events()) with check (public.xos_sees_all_events());
  create policy "field staff scope del" on public.time_clock_settings
    as restrictive for delete to authenticated using (public.xos_sees_all_events());
end $$;

-- ---------------------------------------------------------------------------
-- 2. H1 — staff_schedule_sends and package_audit_log were open to couples.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['staff_schedule_sends', 'package_audit_log'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "authenticated full access" on public.%I', t);
    execute format('drop policy if exists "staff only" on public.%I', t);
    execute format(
      'create policy "staff only" on public.%I for all to authenticated using (public.xos_is_staff()) with check (public.xos_is_staff())',
      t);
  end loop;
  if to_regclass('public.package_audit_log') is not null then
    drop policy if exists "office only" on public.package_audit_log;
    create policy "office only" on public.package_audit_log
      as restrictive for all to authenticated
      using (public.xos_sees_all_events()) with check (public.xos_sees_all_events());
    revoke update, delete, truncate on public.package_audit_log from anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. C2 — outbox claim RPCs were executable by every signed-in user.
--    Only the server (service role) drains the outbox.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.claim_email_outbox(integer, integer)') is not null then
    revoke all on function public.claim_email_outbox(integer, integer) from public, anon, authenticated;
    grant execute on function public.claim_email_outbox(integer, integer) to service_role;
  end if;
  if to_regprocedure('public.claim_sms_outbox(integer, integer)') is not null then
    revoke all on function public.claim_sms_outbox(integer, integer) from public, anon, authenticated;
    grant execute on function public.claim_sms_outbox(integer, integer) to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4. H8 — atomic claim for the couple-app push outbox.
--    Rows stay status='queued' while claimed (the app's pending-popup reads
--    don't change); claimed_at hides them from a second drain until stale.
-- ---------------------------------------------------------------------------
alter table public.app_notification_log add column if not exists claimed_at timestamptz;

create or replace function public.claim_app_notification_outbox(p_limit integer default 50, p_stale_seconds integer default 900)
returns setof public.app_notification_log
language sql
security definer
set search_path = public
as $$
  update app_notification_log l
  set claimed_at = now()
  where l.id in (
    select id from app_notification_log
    where status = 'queued'
      and (claimed_at is null or claimed_at < now() - make_interval(secs => p_stale_seconds))
    order by queued_at
    limit greatest(coalesce(p_limit, 50), 0)
    for update skip locked
  )
  returning l.*;
$$;
revoke all on function public.claim_app_notification_outbox(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_app_notification_outbox(integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. H3 — office tiers below master could promote themselves to master_admin,
--    relink logins, or raise their own pay. The employees guard now covers
--    every non-master caller, not just field staff.
-- ---------------------------------------------------------------------------
create or replace function public.xos_employees_field_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  locked text[] := array['id', 'auth_user_id', 'permission_tier', 'hourly_rate', 'addon_commission_pct',
                         'sales_commission_pct', 'check_in_required', 'is_active', 'employment_type',
                         'staff_category', 'landing_page', 'can_send_as_self', 'display_order',
                         'hl_contact_id', 'legacy_djep_id', 'email'];
  self_locked text[] := array['permission_tier', 'hourly_rate', 'addon_commission_pct', 'sales_commission_pct'];
  master_row_locked text[] := array['permission_tier', 'auth_user_id', 'email', 'is_active',
                                    'hourly_rate', 'addon_commission_pct', 'sales_commission_pct'];
  k text;
  v_uid uuid := auth.uid();
  v_own boolean;
begin
  -- Service role, cron and SQL-editor sessions carry no end-user JWT.
  if v_uid is null then
    return coalesce(new, old);
  end if;

  if public.xos_is_field_staff() then
    if tg_op <> 'UPDATE' then
      raise exception 'field staff cannot % employees', lower(tg_op) using errcode = '42501';
    end if;
    if old.auth_user_id is distinct from v_uid then
      raise exception 'field staff can only update their own profile' using errcode = '42501';
    end if;
    foreach k in array locked loop
      if (to_jsonb(new) -> k) is distinct from (to_jsonb(old) -> k) then
        raise exception 'field staff cannot change employees.%', k using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  if public.xos_is_master() then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    raise exception 'only a master admin can delete employees' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.permission_tier = 'master_admin' then
      raise exception 'only a master admin can create a master admin' using errcode = '42501';
    end if;
    if new.auth_user_id is not null then
      raise exception 'logins are linked by the invite flow, not directly' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id or new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'only a master admin can relink an employee login' using errcode = '42501';
  end if;
  if new.permission_tier is distinct from old.permission_tier
     and (new.permission_tier = 'master_admin' or old.permission_tier = 'master_admin') then
    raise exception 'only a master admin can grant or remove master admin' using errcode = '42501';
  end if;

  v_own := old.auth_user_id = v_uid
           or exists (select 1 from accounts a
                      where a.auth_user_id = v_uid and a.account_type = 'staff' and a.employee_id = old.id);
  if v_own then
    foreach k in array self_locked loop
      if (to_jsonb(new) -> k) is distinct from (to_jsonb(old) -> k) then
        raise exception 'you cannot change your own employees.%', k using errcode = '42501';
      end if;
    end loop;
  end if;

  if old.permission_tier = 'master_admin' then
    foreach k in array master_row_locked loop
      if (to_jsonb(new) -> k) is distinct from (to_jsonb(old) -> k) then
        raise exception 'only a master admin can change a master admin''s %', k using errcode = '42501';
      end if;
    end loop;
  end if;

  return new;
end;
$$;
revoke all on function public.xos_employees_field_guard() from public, anon, authenticated;

drop trigger if exists employees_field_guard on public.employees;
create trigger employees_field_guard
  before insert or update or delete on public.employees
  for each row execute function public.xos_employees_field_guard();

-- accounts decides who is staff (xos_is_staff). Only a master (or the server)
-- may create, retype, relink or remove a staff account.
create or replace function public.xos_accounts_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.xos_is_master() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' and new.account_type = 'staff' then
    raise exception 'only a master admin can create staff accounts' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' and old.account_type = 'staff' then
    raise exception 'only a master admin can remove staff accounts' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (
       new.account_type is distinct from old.account_type
       or new.auth_user_id is distinct from old.auth_user_id
       or new.employee_id is distinct from old.employee_id) then
    raise exception 'only a master admin can change account type or links' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.xos_accounts_guard() from public, anon, authenticated;

drop trigger if exists accounts_guard on public.accounts;
create trigger accounts_guard
  before insert or update or delete on public.accounts
  for each row execute function public.xos_accounts_guard();

-- ---------------------------------------------------------------------------
-- 6. H3/H4 — permission grids are master-only to write. Field staff could
--    insert their own employee_permissions rows (any module, "edit").
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['role_permissions', 'role_settings', 'employee_permissions'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists "master writes ins" on public.%I', t);
    execute format('drop policy if exists "master writes upd" on public.%I', t);
    execute format('drop policy if exists "master writes del" on public.%I', t);
    execute format(
      'create policy "master writes ins" on public.%I as restrictive for insert to authenticated with check (public.xos_is_master())', t);
    execute format(
      'create policy "master writes upd" on public.%I as restrictive for update to authenticated using (public.xos_is_master()) with check (public.xos_is_master())', t);
    execute format(
      'create policy "master writes del" on public.%I as restrictive for delete to authenticated using (public.xos_is_master())', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 7. H6 — staff push tokens. Callers could write any employee_id /
--    effective_tier ('master_admin') onto their own token row. The identity is
--    now always derived from the caller; a second account signing in on the
--    same device takes the token over through a server-side function.
-- ---------------------------------------------------------------------------
create or replace function public.xos_device_tokens_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_emp uuid;
  v_tier text;
begin
  if v_uid is null then
    return new;  -- server (service role) sets identity itself
  end if;
  if new.auth_user_id is distinct from v_uid then
    raise exception 'push tokens can only be registered for yourself' using errcode = '42501';
  end if;
  if not public.xos_is_staff() then
    raise exception 'staff push tokens are for staff logins' using errcode = '42501';
  end if;
  select e.id, e.permission_tier into v_emp, v_tier
  from employees e
  where e.id = (select a.employee_id from accounts a
                where a.auth_user_id = v_uid and a.account_type = 'staff' and a.employee_id is not null
                limit 1)
     or e.auth_user_id = v_uid
  order by (e.auth_user_id = v_uid) desc
  limit 1;
  new.employee_id := v_emp;
  new.effective_tier := v_tier;
  return new;
end;
$$;
revoke all on function public.xos_device_tokens_guard() from public, anon, authenticated;

drop trigger if exists device_tokens_guard on public.device_tokens;
create trigger device_tokens_guard
  before insert or update on public.device_tokens
  for each row execute function public.xos_device_tokens_guard();

create or replace function public.xos_valid_expo_push_token(p_token text)
returns boolean
language sql
immutable
as $$
  select p_token is not null
     and length(p_token) between 20 and 255
     and p_token ~ '^Expo(nent)?PushToken\[[^\]\s]+\]$';
$$;

create or replace function public.xos_register_staff_push_token(
  p_token text,
  p_platform text default null,
  p_device_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_emp uuid;
  v_tier text;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not public.xos_is_staff() then
    raise exception 'staff push tokens are for staff logins' using errcode = '42501';
  end if;
  if not public.xos_valid_expo_push_token(p_token) then
    raise exception 'invalid push token' using errcode = '22023';
  end if;
  -- The device now belongs to this login: stop the previous owner's couple-app pushes.
  delete from app_device_tokens where expo_push_token = p_token and auth_user_id <> v_uid;
  insert into device_tokens (auth_user_id, expo_push_token, platform, device_name, is_active, last_seen_at)
  values (v_uid, p_token, left(p_platform, 40), left(p_device_name, 120), true, now())
  on conflict (expo_push_token) do update
    set auth_user_id = excluded.auth_user_id,
        platform = excluded.platform,
        device_name = excluded.device_name,
        is_active = true,
        last_seen_at = now()
  returning employee_id, effective_tier into v_emp, v_tier;
  return jsonb_build_object('employee_id', v_emp, 'effective_tier', v_tier);
end;
$$;
revoke all on function public.xos_register_staff_push_token(text, text, text) from public, anon;
grant execute on function public.xos_register_staff_push_token(text, text, text) to authenticated, service_role;

create or replace function public.xos_register_app_push_token(
  p_token text,
  p_platform text default null,
  p_device_name text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not public.xos_valid_expo_push_token(p_token) then
    raise exception 'invalid push token' using errcode = '22023';
  end if;
  -- The device now belongs to this login: stop the previous owner's staff pushes.
  delete from device_tokens where expo_push_token = p_token and auth_user_id <> v_uid;
  insert into app_device_tokens (auth_user_id, expo_push_token, platform, device_name, is_active, last_seen_at)
  values (v_uid, p_token, left(p_platform, 40), left(p_device_name, 120), true, now())
  on conflict (expo_push_token) do update
    set auth_user_id = excluded.auth_user_id,
        platform = excluded.platform,
        device_name = excluded.device_name,
        is_active = true,
        last_seen_at = now();
end;
$$;
revoke all on function public.xos_register_app_push_token(text, text, text) from public, anon;
grant execute on function public.xos_register_app_push_token(text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. M5 — security-definer helpers callable by any signed-in user.
-- ---------------------------------------------------------------------------
-- Only render_merge_tags (security definer) calls this one.
do $$
begin
  if to_regprocedure('public.xos_payment_receipt_tags(uuid)') is not null then
    revoke all on function public.xos_payment_receipt_tags(uuid) from public, anon, authenticated;
    grant execute on function public.xos_payment_receipt_tags(uuid) to service_role;
  end if;
end $$;

-- v_event_staff_time_pay (security_invoker) calls these as the signed-in
-- staffer, so they keep their grant and check the caller instead: office staff,
-- or the employee on that event_staff row. Others get NULL.
create or replace function public.xos_time_pay_visible(p_event_staff_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is null
      or (public.xos_is_staff() and (
            public.xos_sees_all_events()
            or exists (select 1 from event_staff es
                       where es.id = p_event_staff_id
                         and es.employee_id in (
                           select e.id from employees e where e.auth_user_id = auth.uid()
                           union all
                           select a.employee_id from accounts a
                           where a.auth_user_id = auth.uid() and a.account_type = 'staff'))));
$$;
revoke all on function public.xos_time_pay_visible(uuid) from public, anon;
grant execute on function public.xos_time_pay_visible(uuid) to authenticated, service_role;

create or replace function public.xos_punch_hours(p_event_staff_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r record;
  open_at timestamptz := null;
  total_ms numeric := 0;
begin
  if not public.xos_time_pay_visible(p_event_staff_id) then
    return null;
  end if;
  for r in
    select punch_type, punched_at
    from public.time_punches
    where event_staff_id = p_event_staff_id and deleted_at is null
    order by punched_at asc, created_at asc
  loop
    if r.punch_type = 'in' then
      if open_at is null then open_at := r.punched_at; end if;
    elsif r.punch_type = 'out' and open_at is not null then
      total_ms := total_ms + extract(epoch from (r.punched_at - open_at)) * 1000;
      open_at := null;
    end if;
  end loop;
  return round((greatest(total_ms, 0) / 3600000.0)::numeric, 4);
end;
$$;
revoke all on function public.xos_punch_hours(uuid) from public, anon;
grant execute on function public.xos_punch_hours(uuid) to authenticated, service_role;

create or replace function public.xos_effective_hourly_rate(p_event_staff_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    es.hourly_rate_override,
    es.timesheet_rate,
    em.hourly_rate,
    0
  )
  from public.event_staff es
  left join public.employees em on em.id = es.employee_id
  where es.id = p_event_staff_id
    and public.xos_time_pay_visible(p_event_staff_id);
$$;
revoke all on function public.xos_effective_hourly_rate(uuid) from public, anon;
grant execute on function public.xos_effective_hourly_rate(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Helper for patching a long function body in place (used by M7 / M15).
--    Applies each (old -> new) pair once; skips a pair whose new text is
--    already present; fails loudly if neither is found so a drifted live
--    definition is never silently left unpatched.
-- ---------------------------------------------------------------------------
create or replace function pg_temp.xos_patch_function(p_signature text, p_pairs text[][])
returns void
language plpgsql
as $$
declare
  v_def text;
  v_new text;
  i int;
begin
  if to_regprocedure(p_signature) is null then
    raise notice 'xos_patch_function: % not found, skipping', p_signature;
    return;
  end if;
  v_def := pg_get_functiondef(to_regprocedure(p_signature));
  v_new := v_def;
  for i in 1 .. array_length(p_pairs, 1) loop
    if position(p_pairs[i][2] in v_new) > 0 then
      continue;
    end if;
    if position(p_pairs[i][1] in v_new) = 0 then
      raise exception 'xos_patch_function: % no longer contains the expected text: %', p_signature, p_pairs[i][1];
    end if;
    v_new := replace(v_new, p_pairs[i][1], p_pairs[i][2]);
  end loop;
  if v_new <> v_def then
    execute v_new;
  end if;
end;
$$;

-- M7 — scheduled-email payment filter counted pending/removed payments and
-- ignored pinned (locked) prices.
select pg_temp.xos_patch_function(
  'public.run_scheduled_emails()',
  array[
    array['select coalesce(sum(quantity * coalesce(ea.price_override, a.default_price)),0) into v_addons',
          'select coalesce(sum(coalesce(ea.quantity, 1) * coalesce(ea.price_override, ea.price_locked, a.default_price, 0)),0) into v_addons'],
    array['v_total := coalesce(e.package_price_override, (select default_price from packages where id = e.package_id), 0)',
          'v_total := coalesce(e.package_price_override, e.package_price_locked, (select default_price from packages where id = e.package_id), 0)'],
    array['select coalesce(sum(amount),0) into v_paid from payments where event_id = e.id;',
          'select coalesce(sum(amount),0) into v_paid from payments where event_id = e.id and status = ''approved'' and deleted_at is null;']
  ]
);

-- M15 (Low part) — daily status actions compared against the server's UTC date.
select pg_temp.xos_patch_function(
  'public.run_daily_status_actions()',
  array[
    array['and event_date is not null and event_date < current_date;',
          'and event_date is not null and event_date < (now() at time zone coalesce((select timezone from company_settings where id = true), ''America/New_York''))::date;'],
    array['and contract_due_date is not null and contract_due_date < current_date;',
          'and contract_due_date is not null and contract_due_date < (now() at time zone coalesce((select timezone from company_settings where id = true), ''America/New_York''))::date;']
  ]
);

-- ---------------------------------------------------------------------------
-- 10. M14 — payment reminders: single runner, dedupe row claimed BEFORE the
--     messages are queued, removed payments ignored.
-- ---------------------------------------------------------------------------
create or replace function public.run_payment_reminders()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  tz text;
  v_today date;
  v_base text := 'https://xos.xpressdjs.com';
  r record;
  sp record;
  t_email record;
  t_sms record;
  v_sender jsonb;
  v_pay_link text;
  v_claim uuid;
  qmail int := 0;
  qsms int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('xos.run_payment_reminders')) then
    return jsonb_build_object('skipped', 'already running', 'ran_at', now());
  end if;

  select coalesce(timezone, 'America/New_York') into tz from company_settings where id = true;
  v_today := (now() at time zone coalesce(tz, 'America/New_York'))::date;

  for r in select * from payment_reminder_rules where is_active loop
    for sp in
      select s.id as sp_id, s.event_id, s.amount, s.due_date,
             e.pay_token, e.client_id,
             c.email as client_email, c.cell_phone as client_cell
      from scheduled_payments s
      join events e on e.id = s.event_id and e.archived_at is null
      left join clients c on c.id = e.client_id
      where s.due_date is not null and not event_financials_hidden(s.event_id)
        and s.due_date + r.offset_days = v_today
        and not exists (
          select 1 from payments p
          where p.scheduled_payment_id = s.id and p.status = 'approved' and p.deleted_at is null)
        and coalesce((select sum(amount) from payments p
                      where p.event_id = e.id and p.status = 'approved' and p.deleted_at is null), 0)
            < coalesce((select sum(amount) from scheduled_payments s2 where s2.event_id = e.id), 0)
        and not exists (
          select 1 from payment_reminder_sends x where x.scheduled_payment_id = s.id and x.rule_id = r.id)
    loop
      v_claim := null;
      insert into payment_reminder_sends (scheduled_payment_id, rule_id)
      values (sp.sp_id, r.id)
      on conflict do nothing
      returning id into v_claim;
      if v_claim is null then
        continue;
      end if;

      v_pay_link := v_base || '/pay/' || sp.pay_token;

      if r.send_email and r.email_template_id is not null
         and sp.client_email is not null and sp.client_email <> '' then
        select subject, body_html into t_email from email_templates where id = r.email_template_id and is_active;
        if found then
          v_sender := resolve_sender(sp.event_id, 'company');
          insert into email_log (event_id, client_id, template_id, to_address,
                                 from_name, from_address, reply_to, subject, body_html, status)
          values (sp.event_id, sp.client_id, r.email_template_id, sp.client_email,
                  v_sender->>'name', v_sender->>'email', v_sender->>'reply_to',
                  render_merge_tags(sp.event_id, t_email.subject),
                  replace(render_merge_tags(sp.event_id, t_email.body_html), '<pay_link>', v_pay_link),
                  'queued');
          qmail := qmail + 1;
        end if;
      end if;

      if r.send_sms and r.sms_template_id is not null
         and sp.client_cell is not null and sp.client_cell <> '' then
        select body_html into t_sms from email_templates where id = r.sms_template_id and is_active and is_sms;
        if found then
          insert into sms_log (event_id, client_id, to_number, body, status)
          values (sp.event_id, sp.client_id, sp.client_cell,
                  xos_html_to_sms(replace(render_merge_tags(sp.event_id, t_sms.body_html), '<pay_link>', v_pay_link)),
                  'queued');
          qsms := qsms + 1;
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('emails', qmail, 'texts', qsms, 'ran_at', now());
end;
$$;
revoke all on function public.run_payment_reminders() from public, anon, authenticated;
grant execute on function public.run_payment_reminders() to service_role;

-- ---------------------------------------------------------------------------
-- 11. M8 — public buckets writable/deletable by any signed-in user.
-- ---------------------------------------------------------------------------
do $$
declare b text;
begin
  if to_regclass('storage.objects') is null then return; end if;
  foreach b in array array['sms-media', 'staff', 'equipment'] loop
    execute format('drop policy if exists %I on storage.objects', b || ' auth insert');
    execute format('drop policy if exists %I on storage.objects', b || ' auth delete');
    execute format(
      'create policy %I on storage.objects for insert to authenticated with check (bucket_id = %L and public.xos_is_staff())',
      b || ' auth insert', b);
    execute format(
      'create policy %I on storage.objects for delete to authenticated using (bucket_id = %L and public.xos_is_staff())',
      b || ' auth delete', b);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 12. L2 — small oracles.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.resolve_sender(uuid, text)') is not null then
    revoke all on function public.resolve_sender(uuid, text) from public, anon, authenticated;
    grant execute on function public.resolve_sender(uuid, text) to service_role;
  end if;
  if to_regprocedure('public.xos_resolve_event_client_id(uuid, text)') is not null then
    revoke all on function public.xos_resolve_event_client_id(uuid, text) from public, anon, authenticated;
    grant execute on function public.xos_resolve_event_client_id(uuid, text) to service_role;
  end if;
end $$;

-- Only someone who can already see the event may ask whether a user hosts it.
create or replace function public.xos_user_is_host(p_event_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    p_user_id is not null
    and (auth.uid() is null or p_user_id = auth.uid() or public.xos_can_access_event(p_event_id))
    and (
      exists (
        select 1 from public.accounts a
        where a.auth_user_id = p_user_id and a.account_type = 'staff'
      )
      or exists (
        select 1 from public.accounts a
        where a.auth_user_id = p_user_id
          and a.account_type = 'client'
          and (
            exists (
              select 1 from public.event_clients ec
              where ec.event_id = p_event_id and ec.client_id = a.client_id
            )
            or exists (
              select 1 from public.events e
              where e.id = p_event_id and e.client_id = a.client_id
            )
          )
      )
      or exists (
        select 1 from public.event_app_members m
        where m.event_id = p_event_id
          and m.auth_user_id = p_user_id
          and m.role = 'host'
      )
    );
$$;
revoke all on function public.xos_user_is_host(uuid, uuid) from public, anon;
grant execute on function public.xos_user_is_host(uuid, uuid) to authenticated, service_role;

-- Trigger functions can't be called directly, but PUBLIC EXECUTE on them is
-- noise in every grant audit. Firing a trigger does not check EXECUTE.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 13. Couple-safe event view for the xpress-client app (My Event tab).
--     Hosts can still `select *` on events today (the live app does), so this
--     migration only ADDS the view; see docs/security-review-2026-12.md for the
--     follow-up that removes hosts' direct events access once the app ships.
--     Runs as the view owner with its own row filter (xos_is_host), so it keeps
--     working after that follow-up. security_barrier stops filter pushdown leaks.
-- ---------------------------------------------------------------------------
create or replace view public.event_couple_view
with (security_barrier = true)
as
select
  e.id,
  e.event_number,
  e.name,
  e.event_date,
  e.setup_time,
  e.start_time,
  e.end_time,
  e.guest_count,
  e.client_id,
  e.event_type_id,
  e.status_id,
  e.venue_id,
  e.venue_room_id,
  e.use_client_address,
  e.package_id,
  e.package_description_override,
  e.planning_template_id,
  e.cover_photo_url,
  e.cover_photo_hidden_at,
  e.demo_mode,
  e.archived_at,
  e.updated_at,
  e.hide_financials,
  h.hidden as financials_hidden,
  case when h.hidden then null else e.package_price_override end as package_price_override,
  case when h.hidden then null else e.package_price_locked end as package_price_locked,
  case when h.hidden then null else e.overtime_hours end as overtime_hours,
  case when h.hidden then null else e.overtime_hourly end as overtime_hourly,
  case when h.hidden then null else e.overtime_fee end as overtime_fee,
  case when h.hidden then null else e.travel_fee end as travel_fee,
  case when h.hidden then null else e.discount1_label end as discount1_label,
  case when h.hidden then null else e.discount1_amount end as discount1_amount,
  case when h.hidden then null else e.discount2_label end as discount2_label,
  case when h.hidden then null else e.discount2_amount end as discount2_amount,
  case when h.hidden then null else e.deposit_value end as deposit_value,
  case when h.hidden then null else e.billing_terms end as billing_terms,
  case when h.hidden then null else e.billing_terms_count end as billing_terms_count,
  case when h.hidden then null else e.autopay_enabled end as autopay_enabled
from public.events e
cross join lateral (select coalesce(public.event_financials_hidden(e.id), false) as hidden) h
where public.xos_is_host(e.id);

comment on view public.event_couple_view is
  'Couple-safe slice of events for the client app. No internal notes, pay token, autopay vault/customer ids, consent IP/UA, sales or staff-only fields; money columns are NULL when event_financials_hidden(). Row filter: xos_is_host(id).';

revoke all on public.event_couple_view from public, anon, authenticated;
grant select on public.event_couple_view to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 14. H2 — server-side record of a staff session's second factor, for the
--     mobile staff API. The web keeps its signed cookies; the app has none, so
--     /api/mobile/sso/exchange and /api/mobile/mfa/email record the proof here
--     (service role only). Until grandfather_until every staff app session is
--     accepted: the couple app's staff mode has no MFA step yet, and a cut-off
--     by session age would lock out anyone who signs in after deploy. After
--     that every staff app session needs a proof (or aal2). Move the date with
--     `update staff_mfa_rollout set grandfather_until = ...` if the apps need longer.
-- ---------------------------------------------------------------------------
create table if not exists public.staff_mfa_sessions (
  session_id uuid primary key,
  user_id uuid not null,
  method text not null check (method in ('sso', 'email', 'passkey', 'totp')),
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists staff_mfa_sessions_user_idx on public.staff_mfa_sessions (user_id);
alter table public.staff_mfa_sessions enable row level security;
revoke all on public.staff_mfa_sessions from public, anon, authenticated;
grant all on public.staff_mfa_sessions to service_role;

create table if not exists public.staff_mfa_rollout (
  id boolean primary key default true check (id),
  enforce_since timestamptz not null default now(),
  grandfather_until timestamptz not null default (now() + interval '30 days')
);
alter table public.staff_mfa_rollout enable row level security;
revoke all on public.staff_mfa_rollout from public, anon, authenticated;
grant all on public.staff_mfa_rollout to service_role;
insert into public.staff_mfa_rollout (id) values (true) on conflict (id) do nothing;

-- The caller has already validated the JWT (and its session) with Supabase Auth;
-- the arguments are kept so a per-session rule can be added without an API change.
create or replace function public.xos_staff_session_grandfathered(p_session_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_session_id is not null
     and p_user_id is not null
     and exists (select 1 from public.staff_mfa_rollout r where now() < r.grandfather_until);
$$;
revoke all on function public.xos_staff_session_grandfathered(uuid, uuid) from public, anon, authenticated;
grant execute on function public.xos_staff_session_grandfathered(uuid, uuid) to service_role;
