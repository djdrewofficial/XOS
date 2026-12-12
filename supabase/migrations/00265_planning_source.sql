-- 00265 — Per-event planning source for event page v2 Planning tab (Phase 8).
--
-- Office picks XOS Planner or Vibo once per event. Null means "derive at read
-- time" from existing data (planning_seeded → xos, else vibo_link → vibo).
-- No row backfill: existing events stay null until someone switches explicitly.
--
-- Additive only. Behind company_settings.event_page_v2 in the app.
--
-- DO NOT apply to production without Drew's explicit OK.

alter table public.events
  add column if not exists planning_source text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_planning_source_check'
      and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_planning_source_check
      check (planning_source is null or planning_source in ('xos', 'vibo'));
  end if;
end $$;

comment on column public.events.planning_source is
  'Event page v2 Planning tab source: xos | vibo. Null = derive at read time from planning_seeded / custom_fields.vibo_link (no backfill).';
