-- 00263 — Service boxes + package items (Phase 6 of the event-page redesign).
--
-- Money tab v2 groups package inclusions and add-ons into service boxes
-- (DJ & MC, Photo Booth & Photos, Special Effects, Lighting, Fees & adjustments).
-- package_items hold what a package includes per box; package_versions.snapshot
-- freezes them when a new version is saved so booked events keep what they were
-- sold. Optional service_category_id on staff / gear / expenses / defaults tags
-- cost to a box for profit-by-service.
--
-- Additive only. Writes NO event money. Seeds service categories by fixed id and
-- maps unambiguous addon_categories by name. Package item rows and duplicate
-- package cleanup live in supabase/backfills/ (never here).
--
-- Behind company_settings.event_page_v2 in the app. Flag-off Financials stay as
-- they are today.
--
-- DO NOT apply to production without Drew's explicit OK.

-- ---------------------------------------------------------------------------
-- Fixed service category ids (seeded below; referenced by backfills + tests)
-- ---------------------------------------------------------------------------
--   a1630001-0000-4000-8000-000000000001  DJ & MC
--   a1630001-0000-4000-8000-000000000002  Photo Booth & Photos
--   a1630001-0000-4000-8000-000000000003  Special Effects
--   a1630001-0000-4000-8000-000000000004  Lighting
--   a1630001-0000-4000-8000-000000000005  Fees & adjustments

-- ---------------------------------------------------------------------------
-- service_categories
-- ---------------------------------------------------------------------------
create table if not exists public.service_categories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  slug        text not null,
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint service_categories_slug_unique unique (slug)
);

comment on table public.service_categories is
  'Money-tab service boxes (DJ & MC, Photo Booth, Effects, Lighting, Fees).';

-- ---------------------------------------------------------------------------
-- Seed the five boxes by fixed id (idempotent; a re-run keeps owner edits)
-- ---------------------------------------------------------------------------
insert into public.service_categories (id, name, slug, sort_order, is_active)
values
  ('a1630001-0000-4000-8000-000000000001', 'DJ & MC', 'dj_mc', 10, true),
  ('a1630001-0000-4000-8000-000000000002', 'Photo Booth & Photos', 'photo_booth', 20, true),
  ('a1630001-0000-4000-8000-000000000003', 'Special Effects', 'special_effects', 30, true),
  ('a1630001-0000-4000-8000-000000000004', 'Lighting', 'lighting', 40, true),
  ('a1630001-0000-4000-8000-000000000005', 'Fees & adjustments', 'fees', 50, true)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- addon_categories.service_category_id + name mapping (unambiguous only)
-- ---------------------------------------------------------------------------
alter table public.addon_categories
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

create index if not exists addon_categories_service_category_idx
  on public.addon_categories (service_category_id)
  where service_category_id is not null;

comment on column public.addon_categories.service_category_id is
  'Which Money-tab service box add-ons in this category belong to. Null = Uncategorized (app falls back to DJ & MC).';

-- Map by exact name where unambiguous. Leaves Discontinued / Event Customization /
-- Logistical / Rentals / etc. null on purpose.
update public.addon_categories
set service_category_id = 'a1630001-0000-4000-8000-000000000003'
where name in ('Effects', 'Special FX Add-ons')
  and service_category_id is null;

update public.addon_categories
set service_category_id = 'a1630001-0000-4000-8000-000000000004'
where name in ('Lighting', 'Lighting Add-ons')
  and service_category_id is null;

update public.addon_categories
set service_category_id = 'a1630001-0000-4000-8000-000000000002'
where name in ('Photo Booth', 'Photo-Booth''s')
  and service_category_id is null;

update public.addon_categories
set service_category_id = 'a1630001-0000-4000-8000-000000000001'
where name in ('Ceremony Addons', 'Karaoke', 'Live Music Xperience')
  and service_category_id is null;

-- ---------------------------------------------------------------------------
-- package_items
-- ---------------------------------------------------------------------------
create table if not exists public.package_items (
  id                    uuid primary key default gen_random_uuid(),
  package_id            uuid not null references public.packages(id) on delete cascade,
  service_category_id   uuid not null references public.service_categories(id),
  name                  text not null,
  client_facing_text    text,
  quantity              numeric not null default 1 check (quantity > 0),
  addon_id              uuid references public.addons(id) on delete set null,
  -- Relative weight for splitting package price across boxes (profit). Null =
  -- unweighted; when every item is null the app puts all package revenue in DJ & MC.
  internal_value        numeric check (internal_value is null or internal_value >= 0),
  -- Role label shown as "not assigned" on the Money tab when no matching crew
  -- is on the event (e.g. 'DJ', 'Lighting Technician').
  needed_role           text,
  sort_order            int not null default 0,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create index if not exists package_items_package_idx
  on public.package_items (package_id, sort_order, id);

create index if not exists package_items_service_category_idx
  on public.package_items (service_category_id);

comment on table public.package_items is
  'What a package includes, bucketed into service boxes. Frozen into package_versions.snapshot on new version.';

comment on column public.package_items.internal_value is
  'Profit-split weight for package price. Null weights are treated as 0; if the sum is 0, all package revenue lands in DJ & MC.';

-- ---------------------------------------------------------------------------
-- Optional service_category_id on cost / assignment tables
-- ---------------------------------------------------------------------------
alter table public.event_staff
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

alter table public.event_equipment
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

alter table public.expenses
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

alter table public.package_equipment_defaults
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

alter table public.addon_equipment_defaults
  add column if not exists service_category_id uuid
    references public.service_categories(id) on delete set null;

create index if not exists event_staff_service_category_idx
  on public.event_staff (event_id, service_category_id)
  where service_category_id is not null;

create index if not exists expenses_service_category_idx
  on public.expenses (event_id, service_category_id)
  where service_category_id is not null;

-- ---------------------------------------------------------------------------
-- RLS: office staff read; owner/admin edit (same helpers as billing / workflows)
-- ---------------------------------------------------------------------------
alter table public.service_categories enable row level security;
alter table public.package_items enable row level security;

do $pol$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'service_categories'
      and policyname = 'office read service_categories'
  ) then
    create policy "office read service_categories" on public.service_categories
      for select to authenticated
      using (public.xos_is_office_staff());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'service_categories'
      and policyname = 'billing edit service_categories'
  ) then
    create policy "billing edit service_categories" on public.service_categories
      for all to authenticated
      using (public.xos_can_edit_billing())
      with check (public.xos_can_edit_billing());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'package_items'
      and policyname = 'office read package_items'
  ) then
    create policy "office read package_items" on public.package_items
      for select to authenticated
      using (public.xos_is_office_staff());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'package_items'
      and policyname = 'billing edit package_items'
  ) then
    create policy "billing edit package_items" on public.package_items
      for all to authenticated
      using (public.xos_can_edit_billing())
      with check (public.xos_can_edit_billing());
  end if;
end
$pol$;

-- Supabase default privileges hand anon ALL on new public tables; take it back.
revoke all on public.service_categories from anon;
revoke all on public.package_items from anon;

grant select on public.service_categories to authenticated;
grant select, insert, update, delete on public.service_categories to service_role;
grant select on public.package_items to authenticated;
grant select, insert, update, delete on public.package_items to service_role;

-- Owner/admin may also mutate via authenticated when xos_can_edit_billing().
grant insert, update, delete on public.service_categories to authenticated;
grant insert, update, delete on public.package_items to authenticated;

-- ---------------------------------------------------------------------------
-- Dry-run helpers for the Phase 6 backfills (read-only). Owner/admin, the
-- service role, or a direct DB session (SQL editor / psql: no SET ROLE).
-- current_setting('role') is the caller's role even inside SECURITY DEFINER.
-- ---------------------------------------------------------------------------
create or replace function public.xos_can_run_backfill_dry_run()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.xos_can_edit_billing()
      or coalesce(auth.role(), '') = 'service_role'
      or coalesce(current_setting('role', true), 'none') in ('service_role', 'none');
$$;
revoke all on function public.xos_can_run_backfill_dry_run() from public, anon;
grant execute on function public.xos_can_run_backfill_dry_run() to authenticated, service_role;

create or replace function public.package_items_villa_dry_run()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not public.xos_can_run_backfill_dry_run() then
    raise exception 'package_items_villa_dry_run: owner/admin only';
  end if;

  select jsonb_build_object(
    'packages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'package_id', p.id,
        'name', p.name,
        'existing_item_count', (
          select count(*)::int from public.package_items pi where pi.package_id = p.id
        ),
        'description_preview', left(coalesce(p.description, ''), 240)
      ) order by p.name)
      from public.packages p
      where p.id in (
        '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
        '006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
        '98991e22-9cb1-4c4f-b88a-577a12b49d0f'
      )
    ), '[]'::jsonb),
    'note', 'Backfill only inserts when a package has zero package_items. See supabase/backfills/package_items_villa_toscana.sql'
  ) into v_result;

  return v_result;
end;
$$;
revoke all on function public.package_items_villa_dry_run() from public, anon;
grant execute on function public.package_items_villa_dry_run() to authenticated, service_role;

create or replace function public.duplicate_toscana_xpress_dry_run()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_keep uuid := '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1';
  v_drop uuid := '1bcdc372-8504-46a0-ba5b-d746d69e403e';
  v_cat  uuid := 'f70e6042-f9e0-4146-a0be-2bb882cd8f49';
  v_result jsonb;
begin
  if not public.xos_can_run_backfill_dry_run() then
    raise exception 'duplicate_toscana_xpress_dry_run: owner/admin only';
  end if;

  select jsonb_build_object(
    'keep', (
      select jsonb_build_object(
        'id', p.id, 'name', p.name, 'category_id', p.category_id, 'is_active', p.is_active,
        'event_count', (select count(*)::int from public.events e where e.package_id = p.id),
        'addon_defaults', coalesce((
          select jsonb_agg(jsonb_build_object('addon_id', d.addon_id, 'quantity', d.quantity))
          from public.package_addon_defaults d where d.package_id = p.id
        ), '[]'::jsonb)
      ) from public.packages p where p.id = v_keep
    ),
    'archive', (
      select jsonb_build_object(
        'id', p.id, 'name', p.name, 'category_id', p.category_id, 'is_active', p.is_active,
        'event_count', (select count(*)::int from public.events e where e.package_id = p.id),
        'addon_defaults', coalesce((
          select jsonb_agg(jsonb_build_object(
            'addon_id', d.addon_id,
            'addon_name', a.name,
            'quantity', d.quantity,
            'already_on_keep', exists (
              select 1 from public.package_addon_defaults k
              where k.package_id = v_keep and k.addon_id = d.addon_id
            )
          ))
          from public.package_addon_defaults d
          left join public.addons a on a.id = d.addon_id
          where d.package_id = p.id
        ), '[]'::jsonb)
      ) from public.packages p where p.id = v_drop
    ),
    'target_category_id', v_cat,
    'target_category_exists', exists (select 1 from public.package_categories where id = v_cat),
    'payer_rules_after', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'notes', r.notes, 'payer', r.payer, 'package_id', r.package_id,
        'package_category_id', r.package_category_id, 'priority', r.priority, 'is_active', r.is_active
      ) order by r.priority), '[]'::jsonb)
      from public.billing_payer_rules r
      where r.notes in (
        'seed:villa-category-packages',
        'seed:villa-uncategorized-toscana-xpress',
        'seed:villa-addons-client',
        'seed:villa-fees-client'
      )
    ),
    'plan', jsonb_build_array(
      'Move package_addon_defaults from archive → keep when missing on keep',
      'Set keep.category_id = Villa Toscana Packages (f70e6042…)',
      'Deactivate archive package (is_active = false); do not repoint events',
      'Category rule still matches keep; uncategorized package rule becomes redundant but harmless'
    )
  ) into v_result;

  return v_result;
end;
$$;
revoke all on function public.duplicate_toscana_xpress_dry_run() from public, anon;
grant execute on function public.duplicate_toscana_xpress_dry_run() to authenticated, service_role;
