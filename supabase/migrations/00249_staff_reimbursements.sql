-- 00249_staff_reimbursements
-- Staff receipt uploads for reimbursement (dry ice, supplies, …).
-- Private storage bucket staff-receipts; office review creates a payable
-- (source=reimbursement) and optionally an expenses row.
-- Also extends payroll_payables.source for general_shift + reimbursement.
-- Repo-only — do not apply from this PR.
-- Idempotent: safe to re-run (drops the policy names it creates).

-- ───────────────────── 1. payable sources ─────────────────────
alter table public.payroll_payables
  drop constraint if exists payroll_payables_source_check;
alter table public.payroll_payables
  add constraint payroll_payables_source_check
  check (source in ('auto', 'manual', 'general_shift', 'reimbursement'));

alter table public.payroll_payables
  add column if not exists staff_shift_id uuid references public.staff_shifts(id) on delete set null;
alter table public.payroll_payables
  add column if not exists reimbursement_id uuid;

create unique index if not exists payroll_payables_general_shift_idx
  on public.payroll_payables (pay_period, employee_id, staff_shift_id)
  where source = 'general_shift' and staff_shift_id is not null;

create unique index if not exists payroll_payables_reimbursement_idx
  on public.payroll_payables (employee_id, reimbursement_id)
  where source = 'reimbursement' and reimbursement_id is not null;

-- ───────────────────── 2. staff_reimbursements ─────────────────────
create table if not exists public.staff_reimbursements (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  merchant text not null,
  purchased_on date not null,
  note text,
  event_id uuid references public.events(id) on delete set null,
  receipt_path text not null,
  status text not null default 'submitted'
    check (status in ('submitted', 'approved', 'declined', 'paid')),
  reviewed_by uuid references public.employees(id) on delete set null,
  reviewed_at timestamptz,
  decline_reason text,
  payable_id uuid references public.payroll_payables(id) on delete set null,
  expense_id uuid references public.expenses(id) on delete set null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists staff_reimbursements_employee_idx
  on public.staff_reimbursements (employee_id, created_at desc);
create index if not exists staff_reimbursements_status_idx
  on public.staff_reimbursements (status, created_at desc);

-- Late FK from payables → reimbursements (table now exists)
do $$ begin
  alter table public.payroll_payables
    add constraint payroll_payables_reimbursement_id_fkey
    foreign key (reimbursement_id) references public.staff_reimbursements(id)
    on delete set null;
exception when duplicate_object then null; end $$;

alter table public.staff_reimbursements enable row level security;
-- Staff-only permissive (clients must not reach this table via xos_sees_all_events).
drop policy if exists "authenticated full access" on public.staff_reimbursements;
drop policy if exists "staff only" on public.staff_reimbursements;
do $$ begin
  create policy "staff only" on public.staff_reimbursements
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

drop policy if exists "field staff scope sel" on public.staff_reimbursements;
drop policy if exists "field staff scope ins" on public.staff_reimbursements;
drop policy if exists "field staff scope upd" on public.staff_reimbursements;
drop policy if exists "field staff scope del" on public.staff_reimbursements;

-- Staff: read + insert own submitted rows. Cannot approve/pay themselves.
create policy "field staff scope sel" on public.staff_reimbursements
  as restrictive for select to authenticated
  using (xos_sees_all_events() or employee_id = xos_current_employee_id());
create policy "field staff scope ins" on public.staff_reimbursements
  as restrictive for insert to authenticated
  with check (
    xos_sees_all_events()
    or (
      employee_id = xos_current_employee_id()
      and status = 'submitted'
      and reviewed_by is null
      and payable_id is null
      and paid_at is null
    )
  );
create policy "field staff scope upd" on public.staff_reimbursements
  as restrictive for update to authenticated
  using (xos_sees_all_events())
  with check (xos_sees_all_events());
create policy "field staff scope del" on public.staff_reimbursements
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- Belt-and-suspenders: field staff cannot flip status/approval columns.
create or replace function public.xos_staff_reimbursements_field_guard()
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
    if new.employee_id is distinct from public.xos_current_employee_id() then
      raise exception 'field staff can only submit their own receipts' using errcode = '42501';
    end if;
    if new.status is distinct from 'submitted' then
      raise exception 'field staff can only submit receipts' using errcode = '42501';
    end if;
    return new;
  end if;
  raise exception 'field staff cannot % reimbursements', lower(tg_op) using errcode = '42501';
end;
$$;

drop trigger if exists staff_reimbursements_field_guard on public.staff_reimbursements;
create trigger staff_reimbursements_field_guard
  before insert or update or delete on public.staff_reimbursements
  for each row execute function public.xos_staff_reimbursements_field_guard();

-- ───────────────────── 3. private storage bucket ─────────────────────
insert into storage.buckets (id, name, public)
values ('staff-receipts', 'staff-receipts', false)
on conflict (id) do update set public = false;

-- Paths: <employee_id>/<uuid>.<ext>
-- Drop every name we create (and legacy aliases) so re-runs are idempotent.
drop policy if exists "staff-receipts own read" on storage.objects;
drop policy if exists "staff-receipts own insert" on storage.objects;
drop policy if exists "staff-receipts own update" on storage.objects;
drop policy if exists "staff-receipts own delete" on storage.objects;
drop policy if exists "staff-receipts office read" on storage.objects;
drop policy if exists "staff-receipts office write" on storage.objects;
drop policy if exists "staff-receipts office update" on storage.objects;
drop policy if exists "staff-receipts office delete" on storage.objects;

-- Staff only. Office (non-field staff) see all; field staff only their folder.
-- Clients must not match: require xos_is_staff() on every branch.
create policy "staff-receipts own read" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'staff-receipts'
    and xos_is_staff()
    and (
      xos_sees_all_events()
      or (storage.foldername(name))[1] = xos_current_employee_id()::text
    )
  );

create policy "staff-receipts own insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'staff-receipts'
    and xos_is_staff()
    and (
      xos_sees_all_events()
      or (storage.foldername(name))[1] = xos_current_employee_id()::text
    )
  );

-- Staff cannot overwrite/delete after submit; office staff can manage.
create policy "staff-receipts office update" on storage.objects
  for update to authenticated
  using (bucket_id = 'staff-receipts' and xos_is_staff() and xos_sees_all_events())
  with check (bucket_id = 'staff-receipts' and xos_is_staff() and xos_sees_all_events());

create policy "staff-receipts office delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'staff-receipts' and xos_is_staff() and xos_sees_all_events());

comment on table public.staff_reimbursements is
  'Staff receipt submissions for reimbursement. Office approves; payable created on approval.';
