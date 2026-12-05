-- Staff UI / outbound-message language preference (en | es).
-- Default English so existing rows and office screens stay unchanged.
-- Field-staff RLS (00217/00218) already lets a staffer update their own
-- employees row for non-locked columns; preferred_language is NOT in the
-- field-staff locked set, so self-service works. Office can update any row
-- via existing employees policies. Self-service profile saves also use the
-- service-role client scoped to the caller's own id (account/actions.ts).

alter table employees
  add column if not exists preferred_language text not null default 'en';

do $$ begin
  alter table employees
    add constraint employees_preferred_language_check
    check (preferred_language in ('en', 'es'));
exception
  when duplicate_object then null;
end $$;

comment on column employees.preferred_language is
  'Staff UI and outbound staff messages language: en (default) or es (Latin American / South Florida Spanish).';
