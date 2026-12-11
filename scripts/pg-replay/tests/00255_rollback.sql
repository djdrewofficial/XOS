-- Reversibility check for migration 00255: run the rollback SQL documented in
-- apps/library-scanner/README.md, confirm nothing is left behind and existing
-- tables are untouched, then re-apply the migration. Rolled back at the end.

\set ON_ERROR_STOP 1
begin;

create temp table before_counts as
  select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'v', 'm')) as relations,
         (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public') as functions;

-- Rollback block copied verbatim from apps/library-scanner/README.md § Rollback.
drop table if exists public.dj_prep_exports cascade;
drop table if exists public.dj_prep_selections cascade;
drop table if exists public.dj_prep_matches cascade;
drop table if exists public.dj_prep_runs cascade;
drop table if exists public.dj_library_ingest_batches cascade;
drop table if exists public.dj_library_play_history cascade;
drop table if exists public.dj_library_tracks cascade;
drop table if exists public.dj_library_folders cascade;
drop table if exists public.dj_library_drives cascade;
drop table if exists public.dj_library_device_tokens cascade;
drop table if exists public.dj_library_pairing_codes cascade;
drop table if exists public.dj_library_devices cascade;
drop function if exists public.xos_owns_library_employee(uuid);
drop function if exists public.xos_is_library_admin();
drop function if exists public.xos_library_employee_id();

do $$
declare n int;
begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and (c.relname like 'dj\_library\_%' or c.relname like 'dj\_prep\_%');
  if n <> 0 then raise exception 'FAIL: % library relations left after rollback', n; end if;
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname like 'xos\_%library%';
  if n <> 0 then raise exception 'FAIL: % library functions left after rollback', n; end if;
  select count(*) into n from pg_policies where tablename like 'dj\_%';
  if n <> 0 then raise exception 'FAIL: % library policies left after rollback', n; end if;
  -- Nothing outside the library was dropped by the cascades.
  if (select relations from before_counts) - 12 <>
     (select count(*) from pg_class c join pg_namespace s on s.oid = c.relnamespace
       where s.nspname = 'public' and c.relkind in ('r', 'v', 'm')) then
    raise exception 'FAIL: rollback dropped relations outside the library';
  end if;
  if (select functions from before_counts) - 3 <>
     (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public') then
    raise exception 'FAIL: rollback dropped functions outside the library';
  end if;
end $$;

\ir ../../../supabase/migrations/00255_dj_library_and_prep.sql

do $$
declare n int;
begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relkind = 'r'
     and (c.relname like 'dj\_library\_%' or c.relname like 'dj\_prep\_%') and c.relrowsecurity;
  if n <> 12 then raise exception 'FAIL: re-apply produced % RLS tables, expected 12', n; end if;
end $$;

rollback;
