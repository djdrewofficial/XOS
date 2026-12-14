-- RLS InitPlan performance: wrap nullary (and stable) xos_* helper calls in
-- (select ...) so Postgres evaluates them once per query instead of once per
-- row. Byte-equivalent policy logic otherwise. Also rewrite xos_is_field_staff
-- into index-friendly exists() branches with (select auth.uid()), and add a
-- partial index for the Recent Payments widget (approved, not deleted, by paid_at).
--
-- SAFE TO RE-RUN. Does NOT change who can see what — only evaluation shape.
-- Do NOT apply to production until Drew approves; commit the file only.

-- ───────────────────────────── xos_is_field_staff ─────────────────────────────
-- Same truth table as 00217 / live: staff linked via employees.auth_user_id OR
-- accounts.employee_id (staff account), with null / employee / marketing tier.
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

comment on function public.xos_is_field_staff() is
  'True for employee/marketing/null-tier staff. InitPlan-friendly exists branches (00267).';

-- ───────────────────────────── payments ─────────────────────────────
drop policy if exists "field staff scope" on public.payments;
create policy "field staff scope" on public.payments as restrictive for all to authenticated
  using ((select public.xos_sees_all_events()))
  with check ((select public.xos_sees_all_events()));

drop policy if exists "hide venue-paid financials" on public.payments;
create policy "hide venue-paid financials" on public.payments as restrictive for select to authenticated
  using (
    (select public.xos_is_staff())
    or (
      (select public.xos_is_host(event_id))
      and (not public.event_financials_hidden(event_id))
    )
  );

drop policy if exists "no marketing access" on public.payments;
create policy "no marketing access" on public.payments as restrictive for all to authenticated
  using (((select public.xos_current_tier()) is distinct from 'marketing'::text))
  with check (((select public.xos_current_tier()) is distinct from 'marketing'::text));

drop policy if exists "read own event payments" on public.payments;
create policy "read own event payments" on public.payments for select to authenticated
  using ((select public.xos_is_host(event_id)));

drop policy if exists "staff write payments" on public.payments;
create policy "staff write payments" on public.payments for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

create index if not exists payments_approved_paid_at_idx
  on public.payments (paid_at desc)
  where status = 'approved' and deleted_at is null;

-- ───────────────────────────── scheduled_payments ─────────────────────────────
drop policy if exists "field staff scope" on public.scheduled_payments;
create policy "field staff scope" on public.scheduled_payments as restrictive for all to authenticated
  using ((select public.xos_sees_all_events()))
  with check ((select public.xos_sees_all_events()));

drop policy if exists "hide venue-paid financials" on public.scheduled_payments;
create policy "hide venue-paid financials" on public.scheduled_payments as restrictive for select to authenticated
  using (
    (select public.xos_is_staff())
    or (
      (select public.xos_is_host(event_id))
      and (not public.event_financials_hidden(event_id))
    )
  );

drop policy if exists "no marketing access" on public.scheduled_payments;
create policy "no marketing access" on public.scheduled_payments as restrictive for all to authenticated
  using (((select public.xos_current_tier()) is distinct from 'marketing'::text))
  with check (((select public.xos_current_tier()) is distinct from 'marketing'::text));

drop policy if exists "read own event scheduled payments" on public.scheduled_payments;
create policy "read own event scheduled payments" on public.scheduled_payments for select to authenticated
  using ((select public.xos_is_host(event_id)));

drop policy if exists "staff write scheduled payments" on public.scheduled_payments;
create policy "staff write scheduled payments" on public.scheduled_payments for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

-- ───────────────────────────── events ─────────────────────────────
drop policy if exists "field staff scope" on public.events;
create policy "field staff scope" on public.events as restrictive for all to authenticated
  using ((select public.xos_sees_all_events()))
  with check ((select public.xos_sees_all_events()));

drop policy if exists "read own events" on public.events;
create policy "read own events" on public.events for select to authenticated
  using ((select public.xos_is_host(id)));

drop policy if exists "staff write events" on public.events;
create policy "staff write events" on public.events for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

-- ───────────────────────────── event_addons ─────────────────────────────
drop policy if exists "field staff scope" on public.event_addons;
create policy "field staff scope" on public.event_addons as restrictive for all to authenticated
  using ((select public.xos_sees_all_events()))
  with check ((select public.xos_sees_all_events()));

drop policy if exists "hide venue-paid financials" on public.event_addons;
create policy "hide venue-paid financials" on public.event_addons as restrictive for select to authenticated
  using (
    (select public.xos_is_staff())
    or (
      (select public.xos_is_host(event_id))
      and (not public.event_financials_hidden(event_id))
    )
  );

drop policy if exists "read own event addons" on public.event_addons;
create policy "read own event addons" on public.event_addons for select to authenticated
  using ((select public.xos_is_host(event_id)));

drop policy if exists "staff write event addons" on public.event_addons;
create policy "staff write event addons" on public.event_addons for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

-- ───────────────────────────── event_staff ─────────────────────────────
drop policy if exists "field staff scope" on public.event_staff;
create policy "field staff scope" on public.event_staff as restrictive for all to authenticated
  using (
    (select public.xos_sees_all_events())
    or (employee_id = (select public.xos_current_employee_id()))
  )
  with check (
    (select public.xos_sees_all_events())
    or (employee_id = (select public.xos_current_employee_id()))
  );

drop policy if exists "staff manage event staff" on public.event_staff;
create policy "staff manage event staff" on public.event_staff for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

-- ───────────────────────────── clients ─────────────────────────────
drop policy if exists "field staff scope" on public.clients;
create policy "field staff scope" on public.clients as restrictive for all to authenticated
  using (
    (select public.xos_sees_all_events())
    or (id in (select public.xos_assigned_client_ids()))
  )
  with check (
    (select public.xos_sees_all_events())
    or (id in (select public.xos_assigned_client_ids()))
  );

drop policy if exists "read own client" on public.clients;
create policy "read own client" on public.clients for select to authenticated
  using (id = (select public.xos_my_client_id()));

drop policy if exists "staff manage clients" on public.clients;
create policy "staff manage clients" on public.clients for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));

-- ───────────────────────────── notifications ─────────────────────────────
drop policy if exists "see own notifications" on public.notifications;
create policy "see own notifications" on public.notifications for select to authenticated
  using ((select public.xos_can_see_notification(target_employee_id, target_roles)));

drop policy if exists "staff delete" on public.notifications;
create policy "staff delete" on public.notifications for delete to authenticated
  using ((select public.xos_is_staff()));

drop policy if exists "staff insert" on public.notifications;
create policy "staff insert" on public.notifications for insert to authenticated
  with check ((select public.xos_is_staff()));

drop policy if exists "update own notifications" on public.notifications;
create policy "update own notifications" on public.notifications for update to authenticated
  using ((select public.xos_can_see_notification(target_employee_id, target_roles)))
  with check ((select public.xos_can_see_notification(target_employee_id, target_roles)));

-- ───────────────────────────── employee_time_off ─────────────────────────────
drop policy if exists "field staff scope" on public.employee_time_off;
create policy "field staff scope" on public.employee_time_off as restrictive for all to authenticated
  using (
    (select public.xos_sees_all_events())
    or (employee_id = (select public.xos_current_employee_id()))
  )
  with check (
    (select public.xos_sees_all_events())
    or (employee_id = (select public.xos_current_employee_id()))
  );

drop policy if exists "staff only" on public.employee_time_off;
create policy "staff only" on public.employee_time_off for all to authenticated
  using ((select public.xos_is_staff()))
  with check ((select public.xos_is_staff()));
