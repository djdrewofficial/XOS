-- A1–A4 access fixes (code audit 2026-12-15).
-- DO NOT apply from an agent — Drew applies after npm run db:snapshot.
--
-- A1: xos_is_staff / field-staff / current-employee helpers require employees.is_active.
-- A2: revoke host-readable secrets on public.events; office reads full rows via
--     xos_staff_events (security definer). Hosts keep SELECT on safe columns the
--     xpress-client app already names (see docs/security-review-2026-12.md).
-- A4 (DB): xos_current_tier no longer invents master_admin for linked inactive/
--     missing rows; notification visibility follows the same rule.

-- ───────────────────────────── A1: active staff only ─────────────────────────────

create or replace function public.xos_is_staff()
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from public.employees e
    where e.auth_user_id = (select auth.uid())
      and coalesce(e.is_active, false)
  ) or exists (
    select 1
    from public.accounts a
    join public.employees e on e.id = a.employee_id
    where a.auth_user_id = (select auth.uid())
      and a.account_type = 'staff'
      and coalesce(e.is_active, false)
  ) or exists (
    -- Owner bootstrap: staff account with no employee link (OWNER_EMAILS path).
    select 1 from public.accounts a
    where a.auth_user_id = (select auth.uid())
      and a.account_type = 'staff'
      and a.employee_id is null
      and not exists (
        select 1 from public.employees e where e.auth_user_id = (select auth.uid())
      )
  );
$function$;

comment on function public.xos_is_staff() is
  'True for an active employee login (auth or accounts.employee_id) or an unlinked staff account. Inactive employees are not staff.';

create or replace function public.xos_is_field_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (select auth.uid()) is not null and (
    exists (
      select 1 from public.employees e
      where e.auth_user_id = (select auth.uid())
        and coalesce(e.is_active, false)
        and (e.permission_tier is null or e.permission_tier in ('employee', 'marketing'))
    )
    or exists (
      select 1
      from public.employees e
      join public.accounts a on a.employee_id = e.id
      where a.auth_user_id = (select auth.uid())
        and a.account_type = 'staff'
        and coalesce(e.is_active, false)
        and (e.permission_tier is null or e.permission_tier in ('employee', 'marketing'))
    )
  );
$$;

comment on function public.xos_is_field_staff() is
  'True for active employee/marketing/null-tier staff. Inactive rows are excluded (00269).';

create or replace function public.xos_current_employee_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select e.id
  from public.employees e
  where e.auth_user_id = (select auth.uid())
    and coalesce(e.is_active, false)
  limit 1;
$$;

-- Deny-by-default tier: no employee / inactive → null (not master_admin).
-- Unlinked staff accounts (owner bootstrap) still resolve via xos_is_staff().
create or replace function public.xos_current_tier()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select e.permission_tier
      from public.employees e
      where e.auth_user_id = (select auth.uid())
        and coalesce(e.is_active, false)
      limit 1
    ),
    case
      when public.xos_is_staff()
       and not exists (
         select 1 from public.employees e
         where e.auth_user_id = (select auth.uid())
       )
      then 'master_admin'
      else null
    end
  );
$$;

create or replace function public.xos_can_see_notification(
  p_target_employee uuid,
  p_target_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.xos_is_staff() and (
    public.xos_current_tier() = 'master_admin'
    or (p_target_employee is null and (p_target_roles is null or p_target_roles = '{}'))
    or p_target_employee = public.xos_current_employee_id()
    or public.xos_current_tier() = any(coalesce(p_target_roles, '{}'))
  );
$$;

-- ───────────────────────────── A2: couple-safe events ─────────────────────────────

-- Ensure the couple view carries every column the xpress-client My Event / Welcome
-- / planning loaders need (named selects on events today; view is the long-term path).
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

-- Office/full staff row (includes secrets). security_invoker=false so column
-- revokes on the base table do not strip these fields for staff readers.
--
-- Column list is frozen at CREATE time (`select e.*` expands then). Whenever
-- public.events gains new columns (e.g. 00271 client_venue_*), recreate this
-- view in the same migration (DROP + CREATE … AS SELECT e.*) or staff will not
-- see the new fields through xos_staff_events. Apply column-adding migrations
-- before this one when both are pending (00271 before 00269 is correct).
drop view if exists public.xos_staff_events;
create view public.xos_staff_events
with (security_invoker = false, security_barrier = true) as
select e.*
from public.events e
where public.xos_is_staff()
  and (public.xos_sees_all_events() or public.xos_is_assigned(e.id));

comment on view public.xos_staff_events is
  'Full events row for active staff (office or assigned). Use instead of base events when secrets are column-revoked from authenticated (00269). Recreate (DROP+CREATE AS SELECT e.*) whenever events gains columns — the * list is frozen at create time.';

revoke all on public.xos_staff_events from public, anon, authenticated;
grant select on public.xos_staff_events to authenticated, service_role;

-- Hosts/authenticated lose table-level SELECT, then get only the safe columns
-- the xpress-client (and portal) already name. Secrets stay off the grant list.
-- Staff read secrets via xos_staff_events / xos_fs_events (definer views).
-- INSERT/UPDATE/DELETE privileges are unchanged so office writes still work.
revoke select on public.events from public, anon, authenticated;

do $grant$
declare
  col text;
  -- Columns the couple app + portal still select from base events. Keep in sync
  -- with docs/security-review-2026-12.md (xpress-client named selects).
  safe text[] := array[
    'id',
    'event_number',
    'name',
    'event_date',
    'setup_time',
    'start_time',
    'end_time',
    'guest_count',
    'client_id',
    'event_type_id',
    'status_id',
    'venue_id',
    'venue_room_id',
    'use_client_address',
    'package_id',
    'package_version_no',
    'package_description_override',
    'package_price_override',
    'package_price_locked',
    'overtime_hours',
    'overtime_hourly',
    'overtime_fee',
    'travel_fee',
    'discount1_label',
    'discount1_amount',
    'discount2_label',
    'discount2_amount',
    'deposit_value',
    'billing_terms',
    'billing_terms_count',
    'autopay_enabled',
    'hide_financials',
    'planning_template_id',
    'planning_seeded',
    'cover_photo_url',
    'cover_photo_hidden_at',
    'demo_mode',
    'demo_mode_enabled_at',
    'archived_at',
    'created_at',
    'updated_at',
    'inquiry_source_id',
    'initial_contact_date',
    'quote_sent_date',
    'contract_sent_date',
    'contract_due_date',
    'contract_signed_date',
    'booked_date'
  ];
  granted text[] := array[]::text[];
begin
  foreach col in array safe loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'events' and column_name = col
    ) then
      granted := array_append(granted, format('%I', col));
    end if;
  end loop;
  if coalesce(cardinality(granted), 0) > 0 then
    execute format(
      'grant select (%s) on public.events to authenticated',
      array_to_string(granted, ', ')
    );
  end if;
end
$grant$;

-- Hosts still need the row filter for the safe columns they select.
drop policy if exists "read own events" on public.events;
create policy "read own events" on public.events for select to authenticated
  using ((select public.xos_is_host(id)));
