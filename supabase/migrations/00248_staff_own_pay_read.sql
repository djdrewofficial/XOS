-- 00248_staff_own_pay_read
-- Field staff may SELECT their own payroll_payables and payroll_payments rows
-- (My Pay). They still cannot insert/update/delete or see anyone else's pay.
-- Replaces the deny-all restrictive policies from 00218 for those two tables.
-- Repo-only — do not apply from this PR.

-- Payables: own employee_id rows readable; writes still office-only.
drop policy if exists "field staff scope" on public.payroll_payables;
drop policy if exists "field staff scope sel" on public.payroll_payables;
drop policy if exists "field staff scope ins" on public.payroll_payables;
drop policy if exists "field staff scope upd" on public.payroll_payables;
drop policy if exists "field staff scope del" on public.payroll_payables;

create policy "field staff scope sel" on public.payroll_payables
  as restrictive for select to authenticated
  using (
    xos_sees_all_events()
    or employee_id = xos_current_employee_id()
  );
create policy "field staff scope ins" on public.payroll_payables
  as restrictive for insert to authenticated
  with check (xos_sees_all_events());
create policy "field staff scope upd" on public.payroll_payables
  as restrictive for update to authenticated
  using (xos_sees_all_events()) with check (xos_sees_all_events());
create policy "field staff scope del" on public.payroll_payables
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- Payments: readable when the parent payable belongs to the current employee.
drop policy if exists "field staff scope" on public.payroll_payments;
drop policy if exists "field staff scope sel" on public.payroll_payments;
drop policy if exists "field staff scope ins" on public.payroll_payments;
drop policy if exists "field staff scope upd" on public.payroll_payments;
drop policy if exists "field staff scope del" on public.payroll_payments;

create policy "field staff scope sel" on public.payroll_payments
  as restrictive for select to authenticated
  using (
    xos_sees_all_events()
    or exists (
      select 1 from public.payroll_payables pp
      where pp.id = payable_id
        and pp.employee_id = xos_current_employee_id()
    )
  );
create policy "field staff scope ins" on public.payroll_payments
  as restrictive for insert to authenticated
  with check (xos_sees_all_events());
create policy "field staff scope upd" on public.payroll_payments
  as restrictive for update to authenticated
  using (xos_sees_all_events()) with check (xos_sees_all_events());
create policy "field staff scope del" on public.payroll_payments
  as restrictive for delete to authenticated
  using (xos_sees_all_events());

-- payroll_settings stays office-only (unchanged from 00218 deny-all).

comment on policy "field staff scope sel" on public.payroll_payables is
  'Field staff can read their own payables for My Pay; office sees all.';
comment on policy "field staff scope sel" on public.payroll_payments is
  'Field staff can read payments on their own payables; office sees all.';
