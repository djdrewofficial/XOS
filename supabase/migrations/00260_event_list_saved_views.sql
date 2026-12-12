-- 00260 — Events list v2 saved views (Phase 4 of the event-page redesign).
--
-- Per-user filter chips ("Save this view"). Owner/admin may mark a view shared
-- so every staff member sees it. Feature flag remains company_settings.event_page_v2
-- (migration 00259); the list redesign is gated by the same flag.
--
-- DO NOT apply to production without Drew's explicit OK.

-- ---------------------------------------------------------------------------
-- Clarify flag covers list + event page
-- ---------------------------------------------------------------------------
comment on column public.company_settings.event_page_v2 is
  'When true, the event redesign (v2) is on: compact event page and the new Events list. Off = classic layouts.';

-- ---------------------------------------------------------------------------
-- event_list_saved_views
-- ---------------------------------------------------------------------------
create table if not exists public.event_list_saved_views (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  -- Serializable filter combo: view, q, status, venue, crew, type, from, to, sort.
  filters     jsonb not null default '{}'::jsonb,
  is_shared   boolean not null default false,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint event_list_saved_views_name_len check (char_length(trim(name)) between 1 and 80)
);

create index if not exists event_list_saved_views_user_idx
  on public.event_list_saved_views (user_id, sort_order, created_at);

create index if not exists event_list_saved_views_shared_idx
  on public.event_list_saved_views (is_shared) where is_shared;

comment on table public.event_list_saved_views is
  'Per-user (and optionally shared) Events list filter combinations for the v2 list chips.';

alter table public.event_list_saved_views enable row level security;

-- Staff see their own views plus any shared ones.
drop policy if exists "event list views select" on public.event_list_saved_views;
create policy "event list views select" on public.event_list_saved_views
  for select to authenticated
  using (
    public.xos_is_staff()
    and (user_id = (select auth.uid()) or is_shared)
  );

-- Anyone staff can insert a view they own. Sharing requires owner/admin.
drop policy if exists "event list views insert" on public.event_list_saved_views;
create policy "event list views insert" on public.event_list_saved_views
  for insert to authenticated
  with check (
    public.xos_is_staff()
    and user_id = (select auth.uid())
    and (not is_shared or public.xos_can_edit_workflows())
  );

drop policy if exists "event list views update" on public.event_list_saved_views;
create policy "event list views update" on public.event_list_saved_views
  for update to authenticated
  using (
    public.xos_is_staff()
    and user_id = (select auth.uid())
  )
  with check (
    public.xos_is_staff()
    and user_id = (select auth.uid())
    and (not is_shared or public.xos_can_edit_workflows())
  );

drop policy if exists "event list views delete" on public.event_list_saved_views;
create policy "event list views delete" on public.event_list_saved_views
  for delete to authenticated
  using (
    public.xos_is_staff()
    and user_id = (select auth.uid())
  );

grant select, insert, update, delete on public.event_list_saved_views to authenticated;
grant all on public.event_list_saved_views to service_role;
