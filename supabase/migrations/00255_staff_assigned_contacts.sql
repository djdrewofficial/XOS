-- Assigned-staff contacts access (field staff / employee + marketing tiers).
--
-- Goal: anyone assigned on event_staff can read that event's clients (couple,
-- planners, and every other event_clients role) — names, phones, emails —
-- and nothing else. Removing the assignment revokes access. Office tiers keep
-- full access. Field staff stay read-only on contact rows (no create/edit/
-- delete of clients or event_clients). Financial tables stay denied by 00218.
--
-- Fixes included:
--   1. xos_current_employee_id() / xos_current_tier() resolve via
--      accounts.employee_id first (same as app getMe), then employees.auth_user_id.
--      Before this, accounts-linked field staff were field-staff for
--      xos_is_field_staff() but had a NULL employee id for assignment helpers,
--      so xos_assigned_client_ids() returned nothing.
--   2. clients + event_clients: restrictive SELECT for assigned contacts;
--      restrictive write policies that only pass for office (xos_sees_all_events).
--
-- Past vs upcoming: not filtered in RLS. Assignment is the only gate. The
-- staff UI defaults to all non-archived assigned events (upcoming first),
-- matching My Events. Archived events stay out of the default list.
--
-- DO NOT apply from this agent run — commit only. Apply via the usual
-- migration workflow when Drew is ready.

-- ───────────────────── 1. employee / tier resolution ─────────────────────

create or replace function public.xos_current_employee_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select a.employee_id
       from accounts a
      where a.auth_user_id = auth.uid()
        and a.account_type = 'staff'
        and a.employee_id is not null
      limit 1),
    (select e.id from employees e where e.auth_user_id = auth.uid() limit 1)
  );
$$;

comment on function public.xos_current_employee_id() is
  'Employee id for the signed-in user: accounts.employee_id (staff) first, else employees.auth_user_id.';

create or replace function public.xos_current_tier()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select e.permission_tier
       from employees e
      where e.id = public.xos_current_employee_id()
      limit 1),
    -- Owner / break-glass staff with no employees row → treat as master_admin
    -- (matches prior behaviour and app OWNER_EMAILS path).
    case when public.xos_is_staff() then 'master_admin' else null end
  );
$$;

comment on function public.xos_current_tier() is
  'permission_tier for the current employee (via xos_current_employee_id); staff with no row → master_admin.';

-- Assignment helpers already call xos_current_employee_id(); recreate so
-- comments/docs stay accurate. Bodies unchanged aside from the dependency.
create or replace function public.xos_assigned_client_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- Primary client on the event + every event_clients row (Bride, Groom,
  -- Planner, Client, Prospective, etc.).
  select e.client_id from events e
  join event_staff es on es.event_id = e.id
  where es.employee_id = public.xos_current_employee_id() and e.client_id is not null
  union
  select ec.client_id from event_clients ec
  join event_staff es on es.event_id = ec.event_id
  where es.employee_id = public.xos_current_employee_id() and ec.client_id is not null;
$$;

-- ───────────────────── 2. clients: read assigned, write office-only ─────────────────────

drop policy if exists "field staff scope" on public.clients;
drop policy if exists "field staff no write" on public.clients;
drop policy if exists "field staff no write upd" on public.clients;
drop policy if exists "field staff no write del" on public.clients;

create policy "field staff scope" on public.clients
  as restrictive for select to authenticated
  using (xos_sees_all_events() or id in (select xos_assigned_client_ids()));

create policy "field staff no write" on public.clients
  as restrictive for insert to authenticated
  with check (xos_sees_all_events());

create policy "field staff no write upd" on public.clients
  as restrictive for update to authenticated
  using (xos_sees_all_events())
  with check (xos_sees_all_events());

create policy "field staff no write del" on public.clients
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- ───────────────────── 3. event_clients: same rule ─────────────────────

drop policy if exists "field staff scope" on public.event_clients;
drop policy if exists "field staff no write" on public.event_clients;
drop policy if exists "field staff no write upd" on public.event_clients;
drop policy if exists "field staff no write del" on public.event_clients;

create policy "field staff scope" on public.event_clients
  as restrictive for select to authenticated
  using (xos_sees_all_events() or xos_is_assigned(event_id));

create policy "field staff no write" on public.event_clients
  as restrictive for insert to authenticated
  with check (xos_sees_all_events());

create policy "field staff no write upd" on public.event_clients
  as restrictive for update to authenticated
  using (xos_sees_all_events())
  with check (xos_sees_all_events());

create policy "field staff no write del" on public.event_clients
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- ───────────────────── 4. convenience view (money-free contact cards) ─────────────────────
-- security_invoker = false so it can join events/clients while field staff are
-- denied on base events (they still only see assigned rows via the WHERE).

drop view if exists public.xos_fs_event_contacts;
create view public.xos_fs_event_contacts
  with (security_invoker = false, security_barrier = true)
as
select
  ec.id as event_client_id,
  ec.event_id,
  e.name as event_name,
  e.event_date,
  e.archived_at,
  ec.client_id,
  ec.role,
  ec.is_primary,
  c.first_name,
  c.last_name,
  c.cell_phone,
  c.email,
  c.organization
from public.event_clients ec
join public.events e on e.id = ec.event_id
join public.clients c on c.id = ec.client_id
where public.xos_is_staff()
  and (public.xos_sees_all_events() or public.xos_is_assigned(ec.event_id));

revoke all on public.xos_fs_event_contacts from public, anon, authenticated;
grant select on public.xos_fs_event_contacts to authenticated, service_role;

comment on view public.xos_fs_event_contacts is
  'Field-staff / office contact cards for event_clients on accessible events. No money columns. SELECT-only.';

notify pgrst, 'reload schema';
