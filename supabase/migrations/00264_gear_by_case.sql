-- 00264 — Gear by case (Phase 7 of the event-page redesign).
--
-- Adds gear types (what an event needs: "10 uplights"), links cases/items to
-- types, tracks per-event requirements filled from package/addon defaults when
-- event_page_v2 is on, prevents the same case on two events the same day
-- (owner/admin may override with a logged reason), and exposes availability /
-- shortage helpers for the Crew & Gear tab and Gear board.
--
-- Additive only. Does not modify existing equipment_items / equipment_systems /
-- event rows (no gear_type_id or status backfill; null status reads as active).
-- Seeds gear types by fixed id.
--
-- Behind company_settings.event_page_v2: the double-book guard, the add-on /
-- package sync triggers and the sync RPC all return immediately while the flag
-- is off, so classic Crew / Equipment behave exactly as today.
--
-- DO NOT apply to production without Drew's explicit OK.

-- ---------------------------------------------------------------------------
-- Fixed gear type ids (seeded below; referenced by tests + starter catalog)
-- ---------------------------------------------------------------------------
--   a1640001-0000-4000-8000-000000000001  Uplights              (Lighting)
--   a1640001-0000-4000-8000-000000000002  DJ rack               (DJ & MC)
--   a1640001-0000-4000-8000-000000000003  Wireless mic kit      (DJ & MC)
--   a1640001-0000-4000-8000-000000000004  Speaker               (DJ & MC)
--   a1640001-0000-4000-8000-000000000005  Cold spark machine    (Special Effects)
--   a1640001-0000-4000-8000-000000000006  Dancing on the Clouds machine (Special Effects)
--   a1640001-0000-4000-8000-000000000007  Moving head           (Lighting)
--   a1640001-0000-4000-8000-000000000008  Photo booth kit       (Photo Booth)

-- ---------------------------------------------------------------------------
-- gear_types
-- ---------------------------------------------------------------------------
create table if not exists public.gear_types (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  unit                  text not null default 'each',
  service_category_id   uuid references public.service_categories(id) on delete set null,
  sort_order            int not null default 0,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint gear_types_name_unique unique (name)
);

comment on table public.gear_types is
  'Catalog of gear kinds an event can need (Uplights, DJ rack, …). Cases and items optionally link here.';

create index if not exists gear_types_service_category_idx
  on public.gear_types (service_category_id)
  where service_category_id is not null;

create index if not exists gear_types_sort_idx
  on public.gear_types (sort_order, name);

-- Seed starter list by fixed id (idempotent; keeps owner renames on conflict)
insert into public.gear_types (id, name, unit, service_category_id, sort_order, is_active)
values
  ('a1640001-0000-4000-8000-000000000001', 'Uplights', 'each',
   'a1630001-0000-4000-8000-000000000004', 10, true),
  ('a1640001-0000-4000-8000-000000000002', 'DJ rack', 'case',
   'a1630001-0000-4000-8000-000000000001', 20, true),
  ('a1640001-0000-4000-8000-000000000003', 'Wireless mic kit', 'kit',
   'a1630001-0000-4000-8000-000000000001', 30, true),
  ('a1640001-0000-4000-8000-000000000004', 'Speaker', 'each',
   'a1630001-0000-4000-8000-000000000001', 40, true),
  ('a1640001-0000-4000-8000-000000000005', 'Cold spark machine', 'each',
   'a1630001-0000-4000-8000-000000000003', 50, true),
  ('a1640001-0000-4000-8000-000000000006', 'Dancing on the Clouds machine', 'each',
   'a1630001-0000-4000-8000-000000000003', 60, true),
  ('a1640001-0000-4000-8000-000000000007', 'Moving head', 'each',
   'a1630001-0000-4000-8000-000000000004', 70, true),
  ('a1640001-0000-4000-8000-000000000008', 'Photo booth kit', 'kit',
   'a1630001-0000-4000-8000-000000000002', 80, true)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Link catalog rows to gear types; case contents + status
-- ---------------------------------------------------------------------------
alter table public.equipment_items
  add column if not exists gear_type_id uuid
    references public.gear_types(id) on delete set null;

alter table public.equipment_systems
  add column if not exists gear_type_id uuid
    references public.gear_types(id) on delete set null;

alter table public.equipment_systems
  add column if not exists contents_qty int;

alter table public.equipment_systems
  add column if not exists status text;

-- Default contents_qty / status for new rows only; leave existing null until office fills them.
alter table public.equipment_systems
  alter column contents_qty set default 1;

alter table public.equipment_systems
  alter column status set default 'active';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'equipment_systems_status_check'
      and conrelid = 'public.equipment_systems'::regclass
  ) then
    alter table public.equipment_systems
      add constraint equipment_systems_status_check
      check (status is null or status in ('active', 'in_repair', 'retired'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'equipment_systems_contents_qty_check'
      and conrelid = 'public.equipment_systems'::regclass
  ) then
    alter table public.equipment_systems
      add constraint equipment_systems_contents_qty_check
      check (contents_qty is null or contents_qty > 0);
  end if;
end $$;

create index if not exists equipment_items_gear_type_idx
  on public.equipment_items (gear_type_id)
  where gear_type_id is not null;

create index if not exists equipment_systems_gear_type_idx
  on public.equipment_systems (gear_type_id)
  where gear_type_id is not null;

create index if not exists equipment_systems_status_idx
  on public.equipment_systems (status)
  where status is not null;

comment on column public.equipment_systems.contents_qty is
  'How many units of the gear type this case covers (e.g. a case of 10 uplights → 10).';

comment on column public.equipment_systems.status is
  'active | in_repair | retired. Only active cases count toward availability.';

-- ---------------------------------------------------------------------------
-- Package / addon defaults may declare a gear_type need (e.g. 10 uplights)
-- ---------------------------------------------------------------------------
alter table public.package_equipment_defaults
  add column if not exists gear_type_id uuid
    references public.gear_types(id) on delete set null;

alter table public.addon_equipment_defaults
  add column if not exists gear_type_id uuid
    references public.gear_types(id) on delete set null;

-- Allow gear-type-only defaults (no item/system): "this package needs 10 uplights".
do $$
declare
  cname text;
begin
  for cname in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'package_equipment_defaults'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%item_id%system_id%'
  loop
    execute format('alter table public.package_equipment_defaults drop constraint %I', cname);
  end loop;
  if not exists (
    select 1 from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'package_equipment_defaults'
      and con.conname = 'package_equipment_defaults_gear_or_catalog_check'
  ) then
    alter table public.package_equipment_defaults
      add constraint package_equipment_defaults_gear_or_catalog_check
      check (item_id is not null or system_id is not null or gear_type_id is not null);
  end if;

  for cname in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'addon_equipment_defaults'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%item_id%system_id%'
  loop
    execute format('alter table public.addon_equipment_defaults drop constraint %I', cname);
  end loop;
  if not exists (
    select 1 from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'addon_equipment_defaults'
      and con.conname = 'addon_equipment_defaults_gear_or_catalog_check'
  ) then
    alter table public.addon_equipment_defaults
      add constraint addon_equipment_defaults_gear_or_catalog_check
      check (item_id is not null or system_id is not null or gear_type_id is not null);
  end if;
end $$;

create index if not exists package_equipment_defaults_gear_type_idx
  on public.package_equipment_defaults (gear_type_id)
  where gear_type_id is not null;

create index if not exists addon_equipment_defaults_gear_type_idx
  on public.addon_equipment_defaults (gear_type_id)
  where gear_type_id is not null;

-- ---------------------------------------------------------------------------
-- event_gear_requirements
-- ---------------------------------------------------------------------------
create table if not exists public.event_gear_requirements (
  id                    uuid primary key default gen_random_uuid(),
  event_id              uuid not null references public.events(id) on delete cascade,
  gear_type_id          uuid not null references public.gear_types(id) on delete restrict,
  quantity              int not null default 1 check (quantity > 0),
  service_category_id   uuid references public.service_categories(id) on delete set null,
  source                text not null default 'manual'
                        check (source in ('package', 'addon', 'manual')),
  venue_provides        boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

comment on table public.event_gear_requirements is
  'What gear an event needs by type. Package/addon rows are synced when event_page_v2 is on; manual rows are never removed by sync.';

create index if not exists event_gear_requirements_event_idx
  on public.event_gear_requirements (event_id);

create index if not exists event_gear_requirements_type_idx
  on public.event_gear_requirements (gear_type_id);

-- One auto row per (event, type, source) so sync can upsert without wiping manuals.
create unique index if not exists event_gear_requirements_auto_uniq
  on public.event_gear_requirements (event_id, gear_type_id, source)
  where source in ('package', 'addon');

-- ---------------------------------------------------------------------------
-- event_equipment: link to a requirement + optional double-book override
-- ---------------------------------------------------------------------------
alter table public.event_equipment
  add column if not exists requirement_id uuid
    references public.event_gear_requirements(id) on delete set null;

alter table public.event_equipment
  add column if not exists double_book_override_reason text;

create index if not exists event_equipment_requirement_idx
  on public.event_equipment (requirement_id)
  where requirement_id is not null;

create index if not exists event_equipment_system_date_idx
  on public.event_equipment (system_id)
  where system_id is not null;

comment on column public.event_equipment.double_book_override_reason is
  'When set by owner/admin, allows the same case on two events the same day. Logged in event_logs.';

-- ---------------------------------------------------------------------------
-- Flag helper: every gear trigger / RPC below is a no-op while this is false.
-- ---------------------------------------------------------------------------
create or replace function public.xos_gear_v2_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select cs.event_page_v2 from public.company_settings cs where cs.id = true), false);
$$;
revoke all on function public.xos_gear_v2_enabled() from public, anon;
grant execute on function public.xos_gear_v2_enabled() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Same-case / same-date conflict (allow owner/admin override with reason)
--
-- Compares events.event_date (a local calendar date), never timestamps. Only
-- other events that hold gear count: not archived, and no status yet or a
-- status that counts toward availability (leads / cancelled do not block).
-- ---------------------------------------------------------------------------
create or replace function public.xos_case_on_other_event(
  p_system_id uuid,
  p_event_id uuid,
  p_event_date date
)
returns table (
  event_equipment_id uuid,
  other_event_id uuid,
  other_event_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select ee.id, e.id, e.name
  from public.event_equipment ee
  join public.events e on e.id = ee.event_id
  left join public.event_statuses es on es.id = e.status_id
  where ee.system_id = p_system_id
    and ee.event_id is distinct from p_event_id
    and e.event_date = p_event_date
    and e.archived_at is null
    and (e.status_id is null or coalesce(es.counts_availability, false))
  limit 5;
$$;
-- Internal to the trigger below; returns other events' names, so not exposed.
revoke all on function public.xos_case_on_other_event(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.xos_case_on_other_event(uuid, uuid, date) to service_role;

create or replace function public.trg_event_equipment_case_date_conflict()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date;
  v_other record;
  v_reason text;
begin
  if new.system_id is null then
    return new;
  end if;

  -- Classic equipment (flag off) keeps today's behavior: no blocking.
  if not public.xos_gear_v2_enabled() then
    return new;
  end if;

  -- Only a new placement (insert, or a changed case/event) is checked.
  if tg_op = 'UPDATE'
     and new.system_id is not distinct from old.system_id
     and new.event_id is not distinct from old.event_id then
    return new;
  end if;

  select event_date into v_date from public.events where id = new.event_id;
  if v_date is null then
    return new;
  end if;

  select * into v_other
  from public.xos_case_on_other_event(new.system_id, new.event_id, v_date)
  limit 1;

  if v_other.other_event_id is null then
    return new;
  end if;

  v_reason := nullif(trim(coalesce(new.double_book_override_reason, '')), '');
  if v_reason is null then
    raise exception 'Case already assigned to "%" on %', v_other.other_event_name, v_date
      using errcode = '23514';
  end if;

  -- Override requires owner/admin when called as a signed-in user.
  if auth.uid() is not null and not public.xos_can_edit_billing() then
    raise exception 'Only owner/admin can double-book a case (override reason provided)'
      using errcode = '42501';
  end if;

  -- Actor comes from the session (auth.uid()), never from the client payload.
  insert into public.event_logs (event_id, actor, action)
  values (
    new.event_id,
    coalesce(public.xos_session_actor(), 'system'),
    format(
      'Case double-book override: system %s also on event %s (%s). Reason: %s',
      new.system_id,
      v_other.other_event_id,
      v_other.other_event_name,
      left(v_reason, 200)
    )
  );

  return new;
end;
$$;
revoke all on function public.trg_event_equipment_case_date_conflict() from public, anon;

drop trigger if exists event_equipment_case_date_conflict on public.event_equipment;
create trigger event_equipment_case_date_conflict
  before insert or update of system_id, event_id, double_book_override_reason
  on public.event_equipment
  for each row execute function public.trg_event_equipment_case_date_conflict();

-- ---------------------------------------------------------------------------
-- Sync requirements from package + addon defaults (flag-gated, keeps manuals)
--
-- Upserts one auto row per (event, gear type, source) and deletes only auto
-- rows whose type is no longer wanted. Manual rows are never touched; kept
-- auto rows keep their id (so event_equipment.requirement_id links survive)
-- and their venue_provides flag. ON CONFLICT on the partial unique index
-- makes concurrent syncs safe.
-- ---------------------------------------------------------------------------
create or replace function public.xos_sync_event_gear_requirements(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pkg uuid;
  v_changed int := 0;
  v_removed int := 0;
  v_kept_manual int := 0;
begin
  if not public.xos_gear_v2_enabled() then
    return jsonb_build_object('skipped', true, 'reason', 'event_page_v2_off');
  end if;

  select package_id into v_pkg from public.events where id = p_event_id;
  if not found then
    -- e.g. event_addons cascade while the event itself is being deleted
    return jsonb_build_object('skipped', true, 'reason', 'event_not_found');
  end if;

  with desired as (
    select
      'package'::text as source,
      ped.gear_type_id,
      greatest(sum(ped.quantity), 1)::int as quantity,
      (array_agg(ped.service_category_id) filter (where ped.service_category_id is not null))[1] as cat
    from public.package_equipment_defaults ped
    where v_pkg is not null
      and ped.package_id = v_pkg
      and ped.gear_type_id is not null
    group by ped.gear_type_id
    union all
    select
      'addon'::text,
      aed.gear_type_id,
      greatest(sum(aed.quantity * greatest(coalesce(ea.quantity, 1), 1)), 1)::int,
      (array_agg(aed.service_category_id) filter (where aed.service_category_id is not null))[1]
    from public.event_addons ea
    join public.addon_equipment_defaults aed on aed.addon_id = ea.addon_id
    where ea.event_id = p_event_id
      and aed.gear_type_id is not null
    group by aed.gear_type_id
  ),
  resolved as (
    select d.source, d.gear_type_id, d.quantity,
           coalesce(d.cat, gt.service_category_id) as service_category_id
    from desired d
    join public.gear_types gt on gt.id = d.gear_type_id
  ),
  up as (
    insert into public.event_gear_requirements as r (
      event_id, gear_type_id, quantity, service_category_id, source
    )
    select p_event_id, x.gear_type_id, x.quantity, x.service_category_id, x.source
    from resolved x
    on conflict (event_id, gear_type_id, source) where source in ('package', 'addon')
    do update set
      quantity = excluded.quantity,
      service_category_id = excluded.service_category_id,
      updated_at = now()
    where (r.quantity, r.service_category_id)
          is distinct from (excluded.quantity, excluded.service_category_id)
    returning 1
  ),
  gone as (
    delete from public.event_gear_requirements r
    where r.event_id = p_event_id
      and r.source in ('package', 'addon')
      and not exists (
        select 1 from resolved x
        where x.source = r.source and x.gear_type_id = r.gear_type_id
      )
    returning 1
  )
  select (select count(*) from up)::int, (select count(*) from gone)::int
  into v_changed, v_removed;

  select count(*)::int into v_kept_manual
  from public.event_gear_requirements
  where event_id = p_event_id and source = 'manual';

  return jsonb_build_object(
    'skipped', false,
    'upserted', v_changed,
    'removed', v_removed,
    'manual_kept', v_kept_manual
  );
end;
$$;
revoke all on function public.xos_sync_event_gear_requirements(uuid) from public, anon, authenticated;
grant execute on function public.xos_sync_event_gear_requirements(uuid) to service_role;

-- RPC for the "Resync" button and server code: office staff (or service role).
create or replace function public.sync_event_gear_requirements(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.xos_gear_v2_enabled() then
    return jsonb_build_object('skipped', true, 'reason', 'event_page_v2_off');
  end if;

  if auth.uid() is not null and not public.xos_is_office_staff() then
    raise exception 'sync_event_gear_requirements: office staff only'
      using errcode = '42501';
  end if;

  return public.xos_sync_event_gear_requirements(p_event_id);
end;
$$;
revoke all on function public.sync_event_gear_requirements(uuid) from public, anon;
grant execute on function public.sync_event_gear_requirements(uuid) to authenticated, service_role;

-- Keep requirements in step with every add-on / package write path (UI, mobile,
-- MCP, payer tools). Each trigger returns immediately while the flag is off.
create or replace function public.trg_event_addons_gear_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.xos_gear_v2_enabled() then
    return null;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.xos_sync_event_gear_requirements(new.event_id);
  end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.event_id is distinct from new.event_id) then
    perform public.xos_sync_event_gear_requirements(old.event_id);
  end if;
  return null;
end;
$$;
revoke all on function public.trg_event_addons_gear_sync() from public, anon;

drop trigger if exists event_addons_gear_sync on public.event_addons;
create trigger event_addons_gear_sync
  after insert or delete or update of addon_id, quantity, event_id
  on public.event_addons
  for each row execute function public.trg_event_addons_gear_sync();

create or replace function public.trg_events_package_gear_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.xos_gear_v2_enabled() then
    return null;
  end if;
  perform public.xos_sync_event_gear_requirements(new.id);
  return null;
end;
$$;
revoke all on function public.trg_events_package_gear_sync() from public, anon;

drop trigger if exists events_package_gear_sync on public.events;
create trigger events_package_gear_sync
  after update of package_id on public.events
  for each row
  when (old.package_id is distinct from new.package_id)
  execute function public.trg_events_package_gear_sync();

drop trigger if exists events_package_gear_sync_ins on public.events;
create trigger events_package_gear_sync_ins
  after insert on public.events
  for each row
  when (new.package_id is not null)
  execute function public.trg_events_package_gear_sync();

-- ---------------------------------------------------------------------------
-- Availability + shortages (same "holds gear" rule as the double-book guard)
-- ---------------------------------------------------------------------------
create or replace function public.gear_availability(p_date date)
returns table (
  gear_type_id uuid,
  gear_type_name text,
  unit text,
  service_category_id uuid,
  capacity int,
  assigned int,
  free int
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.xos_is_office_staff() then
    raise exception 'gear_availability: office staff only' using errcode = '42501';
  end if;

  return query
  with caps as (
    select
      s.gear_type_id as gt_id,
      coalesce(sum(coalesce(s.contents_qty, 1)), 0)::int as capacity
    from public.equipment_systems s
    where s.gear_type_id is not null
      and coalesce(s.status, 'active') = 'active'
      and s.is_active
    group by s.gear_type_id
  ),
  used as (
    select
      s.gear_type_id as gt_id,
      coalesce(sum(coalesce(s.contents_qty, 1)), 0)::int as assigned
    from public.event_equipment ee
    join public.events e on e.id = ee.event_id
    left join public.event_statuses es on es.id = e.status_id
    join public.equipment_systems s on s.id = ee.system_id
    where e.event_date = p_date
      and e.archived_at is null
      and (e.status_id is null or coalesce(es.counts_availability, false))
      and ee.system_id is not null
      and s.gear_type_id is not null
      and coalesce(s.status, 'active') = 'active'
      and s.is_active
    group by s.gear_type_id
  )
  select
    gt.id,
    gt.name,
    gt.unit,
    gt.service_category_id,
    coalesce(c.capacity, 0),
    coalesce(u.assigned, 0),
    greatest(coalesce(c.capacity, 0) - coalesce(u.assigned, 0), 0)
  from public.gear_types gt
  left join caps c on c.gt_id = gt.id
  left join used u on u.gt_id = gt.id
  where gt.is_active
  order by gt.sort_order, gt.name;
end;
$$;
revoke all on function public.gear_availability(date) from public, anon;
grant execute on function public.gear_availability(date) to authenticated, service_role;

create or replace function public.gear_shortages(p_date date)
returns table (
  gear_type_id uuid,
  gear_type_name text,
  needed int,
  capacity int,
  short_by int
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.xos_is_office_staff() then
    raise exception 'gear_shortages: office staff only' using errcode = '42501';
  end if;

  return query
  with demand as (
    select
      egr.gear_type_id as gt_id,
      sum(
        case when egr.venue_provides then 0 else egr.quantity end
      )::int as needed
    from public.event_gear_requirements egr
    join public.events e on e.id = egr.event_id
    left join public.event_statuses es on es.id = e.status_id
    where e.event_date = p_date
      and e.archived_at is null
      and (e.status_id is null or coalesce(es.counts_availability, false))
    group by egr.gear_type_id
  ),
  caps as (
    select
      s.gear_type_id as gt_id,
      coalesce(sum(coalesce(s.contents_qty, 1)), 0)::int as capacity
    from public.equipment_systems s
    where s.gear_type_id is not null
      and coalesce(s.status, 'active') = 'active'
      and s.is_active
    group by s.gear_type_id
  )
  select
    gt.id,
    gt.name,
    d.needed,
    coalesce(c.capacity, 0),
    greatest(d.needed - coalesce(c.capacity, 0), 0)
  from demand d
  join public.gear_types gt on gt.id = d.gt_id
  left join caps c on c.gt_id = d.gt_id
  where d.needed > coalesce(c.capacity, 0)
  order by gt.sort_order, gt.name;
end;
$$;
revoke all on function public.gear_shortages(date) from public, anon;
grant execute on function public.gear_shortages(date) to authenticated, service_role;

-- Overdue cases: checked out, not checked in, past noon the day after the event.
create or replace function public.gear_case_is_overdue(
  p_event_date date,
  p_checked_out_at timestamptz,
  p_checked_in_at timestamptz,
  p_now timestamptz default now()
)
returns boolean
language sql
immutable
as $$
  select
    p_event_date is not null
    and p_checked_out_at is not null
    and p_checked_in_at is null
    and p_now >= ((p_event_date + 1)::timestamp + time '12:00') at time zone 'America/New_York';
$$;
revoke all on function public.gear_case_is_overdue(date, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function public.gear_case_is_overdue(date, timestamptz, timestamptz, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.gear_types enable row level security;
alter table public.event_gear_requirements enable row level security;

do $pol$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'gear_types'
      and policyname = 'office read gear_types'
  ) then
    create policy "office read gear_types" on public.gear_types
      for select to authenticated
      using (public.xos_is_office_staff());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'gear_types'
      and policyname = 'office write gear_types'
  ) then
    create policy "office write gear_types" on public.gear_types
      for all to authenticated
      using (public.xos_is_office_staff())
      with check (public.xos_is_office_staff());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'event_gear_requirements'
      and policyname = 'office read event_gear_requirements'
  ) then
    create policy "office read event_gear_requirements" on public.event_gear_requirements
      for select to authenticated
      using (public.xos_is_office_staff());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'event_gear_requirements'
      and policyname = 'field read assigned event_gear_requirements'
  ) then
    create policy "field read assigned event_gear_requirements" on public.event_gear_requirements
      for select to authenticated
      using (
        public.xos_is_field_staff()
        and public.xos_is_assigned(event_id)
      );
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'event_gear_requirements'
      and policyname = 'office write event_gear_requirements'
  ) then
    create policy "office write event_gear_requirements" on public.event_gear_requirements
      for all to authenticated
      using (public.xos_is_office_staff())
      with check (public.xos_is_office_staff());
  end if;
end
$pol$;

-- Field staff: restrictive scope for requirements (assigned events only)
drop policy if exists "field staff scope" on public.event_gear_requirements;
create policy "field staff scope" on public.event_gear_requirements as restrictive for all to authenticated
  using (public.xos_sees_all_events() or public.xos_is_assigned(event_id))
  with check (public.xos_sees_all_events() or public.xos_is_assigned(event_id));

-- gear_types: field staff may not write; read is office-only via permissive policy
drop policy if exists "field staff scope" on public.gear_types;
create policy "field staff scope" on public.gear_types as restrictive for all to authenticated
  using (public.xos_sees_all_events())
  with check (public.xos_sees_all_events());

revoke all on public.gear_types from anon;
revoke all on public.event_gear_requirements from anon;

grant select on public.gear_types to authenticated;
grant select, insert, update, delete on public.gear_types to authenticated;
grant select, insert, update, delete on public.gear_types to service_role;

grant select on public.event_gear_requirements to authenticated;
grant select, insert, update, delete on public.event_gear_requirements to authenticated;
grant select, insert, update, delete on public.event_gear_requirements to service_role;
