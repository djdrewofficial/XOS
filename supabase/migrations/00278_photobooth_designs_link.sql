-- Photo Booth designs CTA (replaces the TemplatesBooth in-planner catalog).
-- Staff set a website URL + button label on /settings/photobooth; the planner
-- (and a future app update) show a button that opens that URL instead of
-- embedding TemplatesBooth designs.
--
-- NEEDS DREW'S APPROVAL before apply_migration / SQL editor — do not auto-apply.
-- Dev and prod share one Supabase project.

alter table public.company_settings
  add column if not exists photobooth_designs_url text
    default 'https://xpressdjs.com/photobooth-templates/',
  add column if not exists photobooth_designs_label text
    default 'Browse photo-strip designs';

-- Backfill existing single-row settings if columns were added earlier without defaults.
update public.company_settings
set photobooth_designs_url = coalesce(nullif(trim(photobooth_designs_url), ''), 'https://xpressdjs.com/photobooth-templates/')
where id is true;

update public.company_settings
set photobooth_designs_label = coalesce(nullif(trim(photobooth_designs_label), ''), 'Browse photo-strip designs')
where id is true;

comment on column public.company_settings.photobooth_designs_url is
  'External URL couples open to browse photo-strip designs (opens in system/in-app browser). Empty = hide the button. Default: https://xpressdjs.com/photobooth-templates/';
comment on column public.company_settings.photobooth_designs_label is
  'Label for the photo-booth designs CTA button. Falls back to "Browse photo-strip designs" when null/blank.';
