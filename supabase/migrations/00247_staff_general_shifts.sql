-- 00247_staff_general_shifts
-- Settings-managed work types + staff_shifts for warehouse/errands/etc.
-- Punches may belong to either an event assignment OR a general shift (never both).
-- Updates time punch trigger/RLS/sync so general-shift self punches work and
-- event punches + service-role handoff backfill keep working.
-- Extends timesheet_change_requests to cover general shifts.
-- Repo-only — do not apply from this PR.

-- ───────────────────── 1. work types (office-managed) ─────────────────────
create table if not exists public.work_types (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_types_slug_unique unique (slug)
);

alter table public.work_types enable row level security;
-- Permissive staff-only (same pattern as payroll_payables). Clients/guests must
-- not pass just because xos_sees_all_events() is true for non-field-staff logins.
drop policy if exists "authenticated full access" on public.work_types;
drop policy if exists "staff only" on public.work_types;
do $$ begin
  create policy "staff only" on public.work_types
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

-- Field staff: read active types; only office writes.
drop policy if exists "field staff scope sel" on public.work_types;
drop policy if exists "field staff scope ins" on public.work_types;
drop policy if exists "field staff scope upd" on public.work_types;
drop policy if exists "field staff scope del" on public.work_types;
create policy "field staff scope sel" on public.work_types
  as restrictive for select to authenticated
  using (xos_sees_all_events() or active = true);
create policy "field staff scope ins" on public.work_types
  as restrictive for insert to authenticated
  with check (xos_sees_all_events());
create policy "field staff scope upd" on public.work_types
  as restrictive for update to authenticated
  using (xos_sees_all_events()) with check (xos_sees_all_events());
create policy "field staff scope del" on public.work_types
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

insert into public.work_types (name, slug, sort_order, active)
values
  ('Warehouse', 'warehouse', 10, true),
  ('Errands', 'errands', 20, true)
on conflict (slug) do nothing;

-- ───────────────────── 2. staff_shifts ─────────────────────
create table if not exists public.staff_shifts (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  work_type_id uuid not null references public.work_types(id),
  note text,
  status text not null default 'open'
    check (status in ('open', 'submitted', 'approved', 'locked', 'paid')),
  timesheet_hours numeric(10,4),
  timesheet_rate numeric(10,2),
  timesheet_amount numeric(10,2),
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  location_missing boolean not null default false,
  approved_by uuid references public.employees(id) on delete set null,
  approved_at timestamptz,
  locked_at timestamptz,
  payable_id uuid references public.payroll_payables(id) on delete set null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists staff_shifts_employee_idx
  on public.staff_shifts (employee_id, checked_in_at desc nulls last);
create index if not exists staff_shifts_status_idx
  on public.staff_shifts (status, created_at desc);
create index if not exists staff_shifts_work_type_idx
  on public.staff_shifts (work_type_id);

alter table public.staff_shifts enable row level security;
drop policy if exists "authenticated full access" on public.staff_shifts;
drop policy if exists "staff only" on public.staff_shifts;
do $$ begin
  create policy "staff only" on public.staff_shifts
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

drop policy if exists "field staff scope" on public.staff_shifts;
drop policy if exists "field staff scope sel" on public.staff_shifts;
drop policy if exists "field staff scope ins" on public.staff_shifts;
drop policy if exists "field staff scope upd" on public.staff_shifts;
drop policy if exists "field staff scope del" on public.staff_shifts;

-- Own rows for field staff; office sees all. Staff may insert their own open shift
-- (clock-in creates it); they cannot update/delete (admin-only edits).
create policy "field staff scope sel" on public.staff_shifts
  as restrictive for select to authenticated
  using (xos_sees_all_events() or employee_id = xos_current_employee_id());
create policy "field staff scope ins" on public.staff_shifts
  as restrictive for insert to authenticated
  with check (
    xos_sees_all_events()
    or (
      employee_id = xos_current_employee_id()
      and status = 'open'
    )
  );
create policy "field staff scope upd" on public.staff_shifts
  as restrictive for update to authenticated
  using (xos_sees_all_events())
  with check (xos_sees_all_events());
create policy "field staff scope del" on public.staff_shifts
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- Sync path may update stamps/hours while field staff is the session user.
-- INSERT: force open + rate snapshot from employees.hourly_rate; strip all pay/approval.
create or replace function public.xos_staff_shifts_field_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed text[] := array[
    'checked_in_at', 'checked_out_at', 'location_missing', 'timesheet_hours', 'updated_at'
  ];
  emp_rate numeric;
begin
  if current_setting('xos.syncing_punches', true) = '1' then
    return coalesce(new, old);
  end if;
  if auth.uid() is null or not public.xos_is_field_staff() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.employee_id is distinct from public.xos_current_employee_id() then
      raise exception 'field staff can only open their own shifts' using errcode = '42501';
    end if;
    -- Staff must not write their own pay or stamps. Punches + sync own the clock.
    new.status := 'open';
    select e.hourly_rate into emp_rate
    from public.employees e
    where e.id = new.employee_id;
    new.timesheet_rate := emp_rate;
    new.timesheet_amount := null;
    new.timesheet_hours := null;
    new.checked_in_at := null;
    new.checked_out_at := null;
    new.location_missing := false;
    new.approved_by := null;
    new.approved_at := null;
    new.locked_at := null;
    new.paid_at := null;
    new.payable_id := null;
    return new;
  end if;
  if tg_op <> 'UPDATE' then
    raise exception 'field staff cannot % staff shifts', lower(tg_op) using errcode = '42501';
  end if;
  if old.employee_id is distinct from public.xos_current_employee_id() then
    raise exception 'field staff can only touch their own shifts' using errcode = '42501';
  end if;
  if (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise exception 'field staff cannot edit shift pay or approval fields' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists staff_shifts_field_guard on public.staff_shifts;
create trigger staff_shifts_field_guard
  before insert or update or delete on public.staff_shifts
  for each row execute function public.xos_staff_shifts_field_guard();

-- ───────────────────── 3. time_punches: event XOR general shift ─────────────────────
alter table public.time_punches
  alter column event_staff_id drop not null,
  alter column event_id drop not null;

alter table public.time_punches
  add column if not exists staff_shift_id uuid references public.staff_shifts(id) on delete cascade;

-- Drop old check if any, then enforce exactly one parent.
alter table public.time_punches drop constraint if exists time_punches_parent_xor;
alter table public.time_punches
  add constraint time_punches_parent_xor check (
    (
      event_staff_id is not null
      and event_id is not null
      and staff_shift_id is null
    )
    or (
      event_staff_id is null
      and event_id is null
      and staff_shift_id is not null
    )
  );

create index if not exists time_punches_staff_shift_idx
  on public.time_punches (staff_shift_id, punched_at)
  where deleted_at is null and staff_shift_id is not null;

-- Audit table: allow general-shift edits (nullable event_staff_id + staff_shift_id).
alter table public.time_punch_edits
  alter column event_staff_id drop not null;
alter table public.time_punch_edits
  add column if not exists staff_shift_id uuid references public.staff_shifts(id) on delete cascade;

-- ───────────────────── 4. hours helper for shifts ─────────────────────
create or replace function public.xos_shift_punch_hours(p_staff_shift_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  total_seconds numeric := 0;
  r record;
  open_at timestamptz := null;
begin
  for r in
    select punch_type, punched_at
    from public.time_punches
    where staff_shift_id = p_staff_shift_id and deleted_at is null
    order by punched_at, case when punch_type = 'in' then 0 else 1 end
  loop
    if r.punch_type = 'in' then
      open_at := r.punched_at;
    elsif r.punch_type = 'out' and open_at is not null then
      total_seconds := total_seconds + extract(epoch from (r.punched_at - open_at));
      open_at := null;
    end if;
  end loop;
  return round((total_seconds / 3600.0)::numeric, 4);
end;
$$;
revoke all on function public.xos_shift_punch_hours(uuid) from public, anon, authenticated;
grant execute on function public.xos_shift_punch_hours(uuid) to service_role;

create or replace function public.xos_sync_staff_shift_from_punches(p_staff_shift_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  first_in timestamptz;
  last_out timestamptz;
  any_missing boolean;
begin
  if p_staff_shift_id is null then return; end if;
  perform set_config('xos.syncing_punches', '1', true);

  select min(punched_at) filter (where punch_type = 'in'),
         max(punched_at) filter (where punch_type = 'out'),
         coalesce(bool_or(location_missing), false)
    into first_in, last_out, any_missing
  from public.time_punches
  where staff_shift_id = p_staff_shift_id and deleted_at is null;

  update public.staff_shifts ss
  set checked_in_at = first_in,
      checked_out_at = last_out,
      location_missing = any_missing,
      timesheet_hours = case
        when ss.status in ('approved', 'locked', 'paid') then ss.timesheet_hours
        else public.xos_shift_punch_hours(p_staff_shift_id)
      end,
      updated_at = now()
  where ss.id = p_staff_shift_id;
end;
$$;
revoke all on function public.xos_sync_staff_shift_from_punches(uuid) from public, anon, authenticated;

-- After-change: sync event_staff OR staff_shifts depending on parent.
create or replace function public.xos_time_punches_after_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  es_id uuid := coalesce(new.event_staff_id, old.event_staff_id);
  ss_id uuid := coalesce(new.staff_shift_id, old.staff_shift_id);
begin
  if es_id is not null then
    perform public.xos_sync_event_staff_from_punches(es_id);
  end if;
  if ss_id is not null then
    perform public.xos_sync_staff_shift_from_punches(ss_id);
  end if;
  return coalesce(new, old);
end;
$$;

-- ───────────────────── 5. one open Clock in helper ─────────────────────
-- True when the employee's latest unmatched live punch is an In (event or shift).
create or replace function public.xos_employee_has_open_punch(p_employee_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  open_found boolean := false;
  r record;
begin
  if p_employee_id is null then
    return false;
  end if;
  for r in
    select punch_type
    from public.time_punches
    where employee_id = p_employee_id
      and deleted_at is null
    order by punched_at,
             case when punch_type = 'in' then 0 else 1 end
  loop
    if r.punch_type = 'in' then
      open_found := true;
    elsif r.punch_type = 'out' then
      open_found := false;
    end if;
  end loop;
  return open_found;
end;
$$;
-- SECURITY DEFINER: do not let clients/guests probe who is on the clock.
-- before-write trigger is also security definer and can still call this.
revoke all on function public.xos_employee_has_open_punch(uuid) from public, anon, authenticated;
grant execute on function public.xos_employee_has_open_punch(uuid) to service_role;

-- ───────────────────── 6. before-write: event OR shift self punches ─────────────────────
create or replace function public.xos_time_punches_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  es record;
  ss record;
  reason text;
  require_reason boolean;
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null and public.xos_is_field_staff() then
      -- General shift punch
      if new.staff_shift_id is not null then
        select ss0.employee_id, ss0.status
          into ss
        from public.staff_shifts ss0
        where ss0.id = new.staff_shift_id;
        if ss.employee_id is null
           or ss.employee_id is distinct from public.xos_current_employee_id() then
          raise exception 'field staff can only punch their own shifts'
            using errcode = '42501';
        end if;
        if ss.status in ('approved', 'locked', 'paid') then
          raise exception 'this shift is locked' using errcode = '42501';
        end if;
        new.employee_id := ss.employee_id;
        new.event_staff_id := null;
        new.event_id := null;
        new.staff_shift_id := new.staff_shift_id;
        new.source := 'self';
        new.punched_at := now();
        new.created_by := coalesce(public.xos_current_employee_id(), new.created_by);
        new.deleted_at := null;
      else
        -- Event assignment punch (existing behavior)
        select es0.employee_id, es0.event_id
          into es
        from public.event_staff es0
        where es0.id = new.event_staff_id;
        if es.employee_id is null
           or es.employee_id is distinct from public.xos_current_employee_id() then
          raise exception 'field staff can only punch their own assignments'
            using errcode = '42501';
        end if;
        new.employee_id := es.employee_id;
        new.event_id := es.event_id;
        new.staff_shift_id := null;
        new.source := 'self';
        -- Ignore client clock: always stamp server now for self punches.
        new.punched_at := now();
        new.created_by := coalesce(public.xos_current_employee_id(), new.created_by);
        new.deleted_at := null;
      end if;

      -- One open Clock in per person across events and general shifts.
      -- service_role / office paths are not gated here (handoff backfill stays).
      -- Advisory lock serializes two simultaneous Clock-in taps for the same employee.
      if new.punch_type = 'in' then
        perform pg_advisory_xact_lock(
          87201447,
          hashtext(new.employee_id::text)
        );
        if public.xos_employee_has_open_punch(new.employee_id) then
          raise exception 'already on the clock — clock out first'
            using errcode = '23514';
        end if;
      end if;
    end if;
    return new;
  end if;

  -- UPDATE / DELETE: field staff blocked (RLS also denies; belt and suspenders).
  if auth.uid() is not null and public.xos_is_field_staff() then
    raise exception 'field staff cannot % punches', lower(tg_op) using errcode = '42501';
  end if;

  -- Office/direct API edits: when settings require a reason, demand the
  -- transaction-local GUC (set via xos_set_punch_edit_reason in the same tx).
  -- auth.uid() null (service_role / definer paths) is not gated here.
  if auth.uid() is not null and public.xos_sees_all_events() then
    select coalesce(admin_edit_requires_reason, true)
      into require_reason
    from public.time_clock_settings
    where id
    limit 1;
    reason := nullif(btrim(coalesce(current_setting('xos.punch_edit_reason', true), '')), '');
    if coalesce(require_reason, true) and reason is null then
      raise exception 'a reason is required for punch edits' using errcode = '22023';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

-- Audit trigger: support nullable event_staff_id + staff_shift_id
create or replace function public.xos_time_punches_audit_edit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  editor uuid := public.xos_current_employee_id();
  reason text := nullif(btrim(coalesce(current_setting('xos.punch_edit_reason', true), '')), '');
  act text;
  staff_id uuid;
  shift_id uuid;
begin
  if tg_op = 'INSERT' then
    return new;
  end if;

  if editor is null then
    return coalesce(new, old);
  end if;

  reason := coalesce(reason, case
    when tg_op = 'DELETE' then 'deleted'
    when tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then 'deleted'
    else 'updated'
  end);

  if tg_op = 'DELETE' then
    act := 'delete';
    staff_id := old.event_staff_id;
    shift_id := old.staff_shift_id;
    insert into public.time_punch_edits (
      punch_id, event_staff_id, staff_shift_id, action, before_row, after_row, reason, edited_by
    ) values (
      old.id, staff_id, shift_id, act, to_jsonb(old), null, reason, editor
    );
    return old;
  end if;

  if old.deleted_at is null and new.deleted_at is not null then
    act := 'delete';
  else
    act := 'update';
  end if;
  staff_id := new.event_staff_id;
  shift_id := new.staff_shift_id;
  insert into public.time_punch_edits (
    punch_id, event_staff_id, staff_shift_id, action, before_row, after_row, reason, edited_by
  ) values (
    new.id, staff_id, shift_id, act, to_jsonb(old), to_jsonb(new), reason, editor
  );
  return new;
end;
$$;

-- RLS insert: allow own event assignment OR own general shift
drop policy if exists "field staff scope ins" on public.time_punches;
create policy "field staff scope ins" on public.time_punches
  as restrictive for insert to authenticated
  with check (
    xos_sees_all_events()
    or (
      source = 'self'
      and employee_id = xos_current_employee_id()
      and deleted_at is null
      and (
        (
          staff_shift_id is null
          and exists (
            select 1 from public.event_staff es
            where es.id = event_staff_id
              and es.employee_id = xos_current_employee_id()
          )
        )
        or (
          event_staff_id is null
          and exists (
            select 1 from public.staff_shifts ss
            where ss.id = staff_shift_id
              and ss.employee_id = xos_current_employee_id()
          )
        )
      )
    )
  );

-- Audit SELECT: own event assignment OR own shift
drop policy if exists "field staff scope sel" on public.time_punch_edits;
create policy "field staff scope sel" on public.time_punch_edits
  as restrictive for select to authenticated
  using (
    xos_sees_all_events()
    or exists (
      select 1 from public.event_staff es
      where es.id = event_staff_id
        and es.employee_id = xos_current_employee_id()
    )
    or exists (
      select 1 from public.staff_shifts ss
      where ss.id = staff_shift_id
        and ss.employee_id = xos_current_employee_id()
    )
  );

-- ───────────────────── 6. timesheet change requests for shifts ─────────────────────
alter table public.timesheet_change_requests
  alter column event_staff_id drop not null;

alter table public.timesheet_change_requests
  add column if not exists staff_shift_id uuid references public.staff_shifts(id) on delete cascade;

alter table public.timesheet_change_requests drop constraint if exists tcr_parent_xor;
alter table public.timesheet_change_requests
  add constraint tcr_parent_xor check (
    (event_staff_id is not null and staff_shift_id is null)
    or (event_staff_id is null and staff_shift_id is not null)
  );

create index if not exists tcr_staff_shift_idx
  on public.timesheet_change_requests (staff_shift_id, created_at desc)
  where staff_shift_id is not null;

-- Field staff TCR: own event assignment OR own shift (replace deny-all if present)
drop policy if exists "field staff scope" on public.timesheet_change_requests;
drop policy if exists "field staff scope sel" on public.timesheet_change_requests;
drop policy if exists "field staff scope ins" on public.timesheet_change_requests;
drop policy if exists "field staff scope upd" on public.timesheet_change_requests;
drop policy if exists "field staff scope del" on public.timesheet_change_requests;

create policy "field staff scope sel" on public.timesheet_change_requests
  as restrictive for select to authenticated
  using (
    xos_sees_all_events()
    or exists (
      select 1 from public.event_staff es
      where es.id = event_staff_id and es.employee_id = xos_current_employee_id()
    )
    or exists (
      select 1 from public.staff_shifts ss
      where ss.id = staff_shift_id and ss.employee_id = xos_current_employee_id()
    )
  );
-- Field staff may only insert pending, unreviewed requests for their own shift/assignment.
create policy "field staff scope ins" on public.timesheet_change_requests
  as restrictive for insert to authenticated
  with check (
    xos_sees_all_events()
    or (
      status = 'pending'
      and reviewed_by is null
      and reviewed_at is null
      and (
        exists (
          select 1 from public.event_staff es
          where es.id = event_staff_id and es.employee_id = xos_current_employee_id()
        )
        or exists (
          select 1 from public.staff_shifts ss
          where ss.id = staff_shift_id and ss.employee_id = xos_current_employee_id()
        )
      )
    )
  );
create policy "field staff scope upd" on public.timesheet_change_requests
  as restrictive for update to authenticated
  using (xos_sees_all_events()) with check (xos_sees_all_events());
create policy "field staff scope del" on public.timesheet_change_requests
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- Belt-and-suspenders: force pending + clear review fields on field-staff INSERT.
-- Status values stay pending/approved/denied (live check); office decline still writes denied.
create or replace function public.xos_tcr_field_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.xos_is_field_staff() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    return new;
  end if;
  raise exception 'field staff cannot % timesheet change requests', lower(tg_op)
    using errcode = '42501';
end;
$$;

drop trigger if exists tcr_field_guard on public.timesheet_change_requests;
create trigger tcr_field_guard
  before insert or update or delete on public.timesheet_change_requests
  for each row execute function public.xos_tcr_field_guard();

-- ───────────────────── 10. office TCR apply: replace only requested punch side ─────────────────────
-- Approving only a new check-out must keep the live Clock in (and vice versa).
-- Prefer update of the single live punch of that type; insert when missing.
-- Multiple punches of one type: match the current shift stamp, else raise.
-- Signature change: drop old 5-arg form (caller-supplied editor uuid).
-- Revoke first (drop already clears grants; revoke is for partial re-runs).
do $$ begin
  revoke all on function public.xos_apply_staff_shift_timesheet_fix(uuid, timestamptz, timestamptz, text, uuid)
    from public, anon, authenticated;
exception when undefined_function then null; end $$;
drop function if exists public.xos_apply_staff_shift_timesheet_fix(uuid, timestamptz, timestamptz, text, uuid);

create or replace function public.xos_apply_staff_shift_timesheet_fix(
  p_staff_shift_id uuid,
  p_requested_check_in timestamptz,
  p_requested_check_out timestamptz,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  shift record;
  reason text := nullif(btrim(coalesce(p_reason, '')), '');
  editor_id uuid := public.xos_current_employee_id();
  punch_ids uuid[];
  target_id uuid;
  stamp timestamptz;
  after_row public.time_punches;
  r record;
  open_at timestamptz := null;
  has_out boolean := false;
begin
  -- Clients/guests pass xos_sees_all_events(); require staff + office + signed-in.
  -- No SQL payroll:edit helper exists — app already requireModule + requireOffice.
  if auth.uid() is null
     or not public.xos_is_staff()
     or not public.xos_sees_all_events() then
    raise exception 'only office can apply timesheet fixes' using errcode = '42501';
  end if;
  if editor_id is null then
    raise exception 'your login is not linked to an employee profile' using errcode = '42501';
  end if;
  if p_staff_shift_id is null then
    raise exception 'missing shift' using errcode = '22023';
  end if;
  if p_requested_check_in is null and p_requested_check_out is null then
    raise exception 'no times to apply' using errcode = '22023';
  end if;
  if reason is null then
    raise exception 'a reason is required' using errcode = '22023';
  end if;

  select ss.id, ss.employee_id, ss.status, ss.checked_in_at, ss.checked_out_at
    into shift
  from public.staff_shifts ss
  where ss.id = p_staff_shift_id
  for update;
  if shift.id is null then
    raise exception 'shift not found' using errcode = 'P0002';
  end if;
  if shift.status = 'paid' then
    raise exception 'this shift was already paid' using errcode = '23514';
  end if;

  -- Unlock so punch sync can recompute hours (locked/approved freeze hours).
  if shift.status in ('approved', 'locked') then
    update public.staff_shifts
    set status = 'open',
        approved_at = null,
        approved_by = null,
        locked_at = null,
        timesheet_amount = null,
        timesheet_hours = null,
        timesheet_rate = null,
        updated_at = now()
    where id = p_staff_shift_id;
  end if;

  perform public.xos_set_punch_edit_reason(reason);

  -- Replace only the requested side(s). Unrequested live punches stay put.
  if p_requested_check_in is not null then
    select coalesce(array_agg(tp.id order by tp.punched_at), '{}')
      into punch_ids
    from public.time_punches tp
    where tp.staff_shift_id = p_staff_shift_id
      and tp.deleted_at is null
      and tp.punch_type = 'in';

    if cardinality(punch_ids) = 0 then
      insert into public.time_punches (
        staff_shift_id, event_staff_id, event_id, employee_id,
        punch_type, punched_at, location_missing, source, created_by
      ) values (
        p_staff_shift_id, null, null, shift.employee_id,
        'in', p_requested_check_in, true, 'admin', editor_id
      )
      returning * into after_row;
      insert into public.time_punch_edits (
        punch_id, event_staff_id, staff_shift_id, action, before_row, after_row, reason, edited_by
      ) values (
        after_row.id, null, p_staff_shift_id, 'insert', null, to_jsonb(after_row), reason, editor_id
      );
    elsif cardinality(punch_ids) = 1 then
      target_id := punch_ids[1];
      update public.time_punches
      set punched_at = p_requested_check_in,
          source = 'admin'
      where id = target_id;
    else
      stamp := shift.checked_in_at;
      select tp.id into target_id
      from public.time_punches tp
      where tp.id = any (punch_ids)
        and stamp is not null
        and tp.punched_at = stamp
      order by tp.punched_at
      limit 1;
      if target_id is null then
        raise exception
          'this shift has multiple Clock in punches — fix them on Payroll first'
          using errcode = '23514';
      end if;
      update public.time_punches
      set punched_at = p_requested_check_in,
          source = 'admin'
      where id = target_id;
    end if;
  end if;

  if p_requested_check_out is not null then
    select coalesce(array_agg(tp.id order by tp.punched_at), '{}')
      into punch_ids
    from public.time_punches tp
    where tp.staff_shift_id = p_staff_shift_id
      and tp.deleted_at is null
      and tp.punch_type = 'out';

    if cardinality(punch_ids) = 0 then
      insert into public.time_punches (
        staff_shift_id, event_staff_id, event_id, employee_id,
        punch_type, punched_at, location_missing, source, created_by
      ) values (
        p_staff_shift_id, null, null, shift.employee_id,
        'out', p_requested_check_out, true, 'admin', editor_id
      )
      returning * into after_row;
      insert into public.time_punch_edits (
        punch_id, event_staff_id, staff_shift_id, action, before_row, after_row, reason, edited_by
      ) values (
        after_row.id, null, p_staff_shift_id, 'insert', null, to_jsonb(after_row), reason, editor_id
      );
    elsif cardinality(punch_ids) = 1 then
      target_id := punch_ids[1];
      update public.time_punches
      set punched_at = p_requested_check_out,
          source = 'admin'
      where id = target_id;
    else
      stamp := shift.checked_out_at;
      select tp.id into target_id
      from public.time_punches tp
      where tp.id = any (punch_ids)
        and stamp is not null
        and tp.punched_at = stamp
      order by tp.punched_at
      limit 1;
      if target_id is null then
        raise exception
          'this shift has multiple Clock out punches — fix them on Payroll first'
          using errcode = '23514';
      end if;
      update public.time_punches
      set punched_at = p_requested_check_out,
          source = 'admin'
      where id = target_id;
    end if;
  end if;

  -- Final sequence must pair In then Out (same order as xos_shift_punch_hours).
  -- Only-In (still open) is allowed; Out with no In, Out-before-In, or leftover In after Out → roll back.
  for r in
    select punch_type, punched_at
    from public.time_punches
    where staff_shift_id = p_staff_shift_id and deleted_at is null
    order by punched_at, case when punch_type = 'in' then 0 else 1 end
  loop
    if r.punch_type = 'out' then
      has_out := true;
      if open_at is null then
        raise exception 'Clock in must be before Clock out' using errcode = '23514';
      end if;
      if r.punched_at < open_at then
        raise exception 'Clock in must be before Clock out' using errcode = '23514';
      end if;
      open_at := null;
    elsif r.punch_type = 'in' then
      if open_at is not null then
        raise exception 'Clock in must be before Clock out' using errcode = '23514';
      end if;
      open_at := r.punched_at;
    end if;
  end loop;
  if has_out and open_at is not null then
    raise exception 'Clock in must be before Clock out' using errcode = '23514';
  end if;
end;
$$;

revoke all on function public.xos_apply_staff_shift_timesheet_fix(uuid, timestamptz, timestamptz, text)
  from public, anon;
grant execute on function public.xos_apply_staff_shift_timesheet_fix(uuid, timestamptz, timestamptz, text)
  to authenticated, service_role;

comment on table public.work_types is
  'Settings-managed labels for non-event staff shifts (Warehouse, Errands, …).';
comment on table public.staff_shifts is
  'General (non-event) staff shifts. Approval before payroll, same as event time.';
comment on column public.time_punches.staff_shift_id is
  'When set, this punch belongs to a general shift (event_staff_id/event_id must be null).';
comment on function public.xos_employee_has_open_punch(uuid) is
  'True when employee has an unmatched live Clock in (event or general shift). Not executable by authenticated clients.';
comment on function public.xos_tcr_field_guard() is
  'Field staff TCR inserts are forced to status=pending with no reviewer.';
comment on function public.xos_apply_staff_shift_timesheet_fix(uuid, timestamptz, timestamptz, text) is
  'Office TCR apply for general shifts: replace only requested punch side(s) in one transaction. Requires staff + sees_all_events; editor from xos_current_employee_id().';
