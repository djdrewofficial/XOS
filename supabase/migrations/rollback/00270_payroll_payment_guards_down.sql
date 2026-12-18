-- Rollback for 00270_payroll_payment_guards.sql. NOT a numbered migration —
-- run by hand in the SQL editor if needed.
--
-- Order: redeploy app code that does NOT require voided_at / RESTRICT first,
-- then run this. Restoring CASCADE will again allow payable deletes to wipe
-- payment rows — only do that if you intend to undo the audit fix.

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
    foreign key (payable_id) references public.payroll_payables (id) on delete cascade;
end $$;

drop index if exists public.payroll_payments_active_payable_idx;

alter table public.payroll_payments drop column if exists void_reason;
alter table public.payroll_payments drop column if exists voided_by;
alter table public.payroll_payments drop column if exists voided_at;

notify pgrst, 'reload schema';
