-- 00259 — Event page v2 shell (Phase 1 of the event-page redesign).
--
-- Feature flag company_settings.event_page_v2 defaults OFF so prod keeps the
-- classic header / tabs until Drew flips it. Defensive readers treat a missing
-- column as false.
--
-- DO NOT apply to production without Drew's explicit OK.

alter table public.company_settings
  add column if not exists event_page_v2 boolean not null default false;

comment on column public.company_settings.event_page_v2 is
  'When true, the event page uses the Phase 1 redesign (compact header, Overview tab, remapped tabs). Off = classic layout.';
