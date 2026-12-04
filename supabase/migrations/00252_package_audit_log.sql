-- Package field audit log (who / field / old → new / when).
-- Used when catalog overtime (and similar money fields) change via the package
-- editor or MCP packages_update. Events keep the overtime on their pinned
-- package_versions.snapshot; this table records the catalog change itself.

create table if not exists public.package_audit_log (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.packages(id) on delete cascade,
  actor text not null default 'system',
  field text not null,
  old_value text,
  new_value text,
  created_at timestamptz not null default now()
);

comment on table public.package_audit_log is
  'Per-field catalog change history for packages (actor, old value, new value, when).';

create index if not exists package_audit_log_package_idx
  on public.package_audit_log (package_id, created_at desc);

alter table public.package_audit_log enable row level security;

do $$ begin
  create policy "authenticated full access" on public.package_audit_log
    for all to authenticated using (true) with check (true);
exception when duplicate_object then null;
end $$;

-- service_role (MCP admin client) needs write access too
grant select, insert on public.package_audit_log to authenticated;
grant all on public.package_audit_log to service_role;
