-- W1/W2 payroll audit: keep payment history when correcting payables.
-- 1) Soft-void columns on payroll_payments (history stays; voided rows stop counting).
-- 2) FK payroll_payments.payable_id → payroll_payables: CASCADE → RESTRICT so deleting
--    a payable cannot wipe its payments.
--
-- Pre-apply check (read-only; safe on shared prod):
--   select conname, confdeltype
--   from pg_constraint
--   where conrelid = 'public.payroll_payments'::regclass and contype = 'f'
--     and conkey = (select array_agg(attnum) from pg_attribute
--                   where attrelid = 'public.payroll_payments'::regclass
--                     and attname = 'payable_id');
--   -- confdeltype 'c' = cascade (current); after apply expect 'r' = restrict.
--   select count(*) as payment_rows from public.payroll_payments;
--   select payable_id, count(*) as payments
--   from public.payroll_payments group by payable_id
--   having count(*) > 0;
-- Existing rows always satisfy RESTRICT (CASCADE never left orphans). No data rewrite.

alter table public.payroll_payments
  add column if not exists voided_at timestamptz,
  add column if not exists voided_by uuid references public.employees(id) on delete set null,
  add column if not exists void_reason text;

comment on column public.payroll_payments.voided_at is
  'When set, this payment no longer counts toward amount paid; row kept for audit.';
comment on column public.payroll_payments.voided_by is
  'Employee who voided the payment (office / MCP editor).';
comment on column public.payroll_payments.void_reason is
  'Required reason when voiding (e.g. mark unpaid correction).';

create index if not exists payroll_payments_active_payable_idx
  on public.payroll_payments (payable_id)
  where voided_at is null;

do $$
declare
  cname text;
begin
  select con.conname into cname
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  join pg_attribute att on att.attrelid = rel.oid and att.attnum = any (con.conkey)
  where nsp.nspname = 'public'
    and rel.relname = 'payroll_payments'
    and att.attname = 'payable_id'
    and con.contype = 'f'
  limit 1;
  if cname is not null then
    execute format('alter table public.payroll_payments drop constraint %I', cname);
  end if;
  alter table public.payroll_payments
    add constraint payroll_payments_payable_id_fkey
    foreign key (payable_id) references public.payroll_payables (id) on delete restrict;
end $$;

notify pgrst, 'reload schema';
