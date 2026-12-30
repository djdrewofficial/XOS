-- Photo Booth designs CTA (replaces the TemplatesBooth in-planner catalog).
-- Staff set a website URL + button label on /settings/photobooth; the planner
-- shows a button that opens that URL instead of embedding TemplatesBooth designs.
--
-- Semantics for photobooth_designs_url:
--   NULL  = unset → planner falls back to the default URL
--   ''    = staff cleared → hide the button
--   other = use that URL
--
-- Couples cannot SELECT company_settings (staff-only RLS). The planner reads
-- these two fields via the service-role client after requireEventMember —
-- no public policy / RPC needed.
--
-- NEEDS DREW'S APPROVAL before apply_migration / SQL editor — do not auto-apply.
-- Dev and prod share one Supabase project.

alter table public.company_settings
  add column if not exists photobooth_designs_url text
    default 'https://xpressdjs.com/photobooth-templates/',
  add column if not exists photobooth_designs_label text
    default 'Browse photo-strip designs';

-- Backfill only NULL (never overwrite an intentional empty string).
update public.company_settings
set photobooth_designs_url = 'https://xpressdjs.com/photobooth-templates/'
where id is true and photobooth_designs_url is null;

update public.company_settings
set photobooth_designs_label = 'Browse photo-strip designs'
where id is true and photobooth_designs_label is null;

comment on column public.company_settings.photobooth_designs_url is
  'External URL couples open to browse photo-strip designs (opens in system/in-app browser). NULL = default URL; empty string = hide the button. Default: https://xpressdjs.com/photobooth-templates/';
comment on column public.company_settings.photobooth_designs_label is
  'Label for the photo-booth designs CTA button. Falls back to "Browse photo-strip designs" when null/blank.';
