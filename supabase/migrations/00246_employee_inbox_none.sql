-- 00246_employee_inbox_none
-- Match production (Dec 1 2026): employee role inbox access is 'none'.
-- Idempotent. Does not touch per-employee overrides.
-- Safe to re-run. Do not apply from this PR — repo-only until Drew applies it.

update public.role_permissions
set access = 'none'
where role = 'employee'
  and module = 'inbox'
  and access is distinct from 'none';

insert into public.role_permissions (role, module, access)
select 'employee', 'inbox', 'none'
where not exists (
  select 1 from public.role_permissions
  where role = 'employee' and module = 'inbox'
);
