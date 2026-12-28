-- Rollback for 00269_audit_a1_a4_access_fixes.sql. NOT a numbered migration —
-- run by hand in the SQL editor if needed AFTER or WITH a revert of the app
-- code that reads xos_staff_events / fails closed on MFA and role lookup.
--
-- Order: redeploy app code that expects base `events` for office selects and
-- the old fail-open MFA/tier behavior first, then run this.

-- 1. Drop staff full-row view.
drop view if exists public.xos_staff_events;

-- 2. Restore table-level SELECT for authenticated (pre-00269 shape).
grant select on public.events to authenticated;

-- 3. Restore xos_is_staff / field staff / current helpers from 00143 + 00267 + 00126/00127.
create or replace function public.xos_is_staff()
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from accounts a
    where a.auth_user_id = auth.uid()
      and a.account_type = 'staff'
  ) or exists (
    select 1 from employees e
    where e.auth_user_id = auth.uid()
  );
$function$;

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
        and (e.permission_tier is null or e.permission_tier in ('employee', 'marketing'))
    )
    or exists (
      select 1
      from public.employees e
      join public.accounts a on a.employee_id = e.id
      where a.auth_user_id = (select auth.uid())
        and a.account_type = 'staff'
        and (e.permission_tier is null or e.permission_tier in ('employee', 'marketing'))
    )
  );
$$;

create or replace function public.xos_current_employee_id()
returns uuid
language sql stable security definer set search_path = public
as $$
  select id from employees where auth_user_id = auth.uid() limit 1;
$$;

create or replace function public.xos_current_tier()
returns text
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select permission_tier from employees where auth_user_id = auth.uid() limit 1),
    case when xos_is_staff() then 'master_admin' else null end
  );
$$;

create or replace function public.xos_can_see_notification(
  p_target_employee uuid,
  p_target_roles text[]
)
returns boolean
language sql stable security definer set search_path = public
as $$
  select xos_is_staff() and (
    coalesce(xos_current_tier(), 'master_admin') = 'master_admin'
    or (p_target_employee is null and (p_target_roles is null or p_target_roles = '{}'))
    or p_target_employee = xos_current_employee_id()
    or xos_current_tier() = any(coalesce(p_target_roles, '{}'))
  );
$$;

-- 4. event_couple_view body matches 00256 (unchanged columns); recreate grant.
revoke all on public.event_couple_view from public, anon, authenticated;
grant select on public.event_couple_view to authenticated, service_role;

-- 5. Host read policy (same as 00267).
drop policy if exists "read own events" on public.events;
create policy "read own events" on public.events for select to authenticated
  using ((select public.xos_is_host(id)));
