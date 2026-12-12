-- BACKFILL — Package items for the three Villa Toscana packages (Phase 6).
-- DO NOT auto-apply. Lives under supabase/backfills/ so the migration chain never
-- runs it. Review first with:
--   select public.package_items_villa_dry_run();
-- Take `npm run db:snapshot` first (docs/db-recovery-runbook.md).
--
-- Inserts package_items parsed from each package's description text. Only fills
-- packages that currently have ZERO package_items (idempotent / empty-only).
-- Requires migration 00263.
--
-- Package ids (prod):
--   06788a47-21e8-4c45-95e4-cb4bc3d4a5b1  Toscana Xpress Package (in use)
--   006a8d46-9e3d-4b6f-9252-581ebb7eba1d  Toscana Xperience Package
--   98991e22-9cb1-4c4f-b88a-577a12b49d0f  Toscana Xperience Plus Package
--
-- Service category ids (00263):
--   a1630001-…0001 DJ & MC
--   a1630001-…0002 Photo Booth & Photos
--   a1630001-…0003 Special Effects
--   a1630001-…0004 Lighting
--   a1630001-…0005 Fees & adjustments

begin;

do $guard$
begin
  if to_regclass('public.package_items') is null then
    raise exception 'package_items backfill: apply migration 00263 first';
  end if;
end
$guard$;

-- Helper: insert one item only when the package still has no items at all.
-- We gate per-package with NOT EXISTS (any item for that package).

-- ========== Toscana Xpress Package (06788a47) ==========
-- Description lines → boxes (DJ/MC coverage + cold sparks + planning).
insert into public.package_items (
  package_id, service_category_id, name, client_facing_text, quantity,
  needed_role, internal_value, sort_order
)
select v.*
from (values
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1'::uuid,
   'a1630001-0000-4000-8000-000000000001'::uuid,
   'Ceremony (1 hour)',
   'Ceremony (1 hour): 30 minute prelude + 30 minute ceremony, with microphones and music',
   1::numeric, null::text, 100::numeric, 10),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000001',
   'Cocktail Hour (1 hour)',
   'Cocktail Hour (1 hour)',
   1, null, 100, 20),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000001',
   'Reception (4 hours)',
   'Reception (4 hours)',
   1, null, 200, 30),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000001',
   'Professional DJ/MC',
   'Professional DJ/MC who handles intros, announcements and the flow of the night',
   1, 'DJ', 400, 40),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000003',
   'Cold spark machines (2)',
   '2 cold spark machines, provided by Villa Toscana through our partnership',
   2, null, 150, 50),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000001',
   'Planning app',
   'Access to our planning app (upload playlists, manage timelines, and manage special moments)',
   1, null, 50, 60),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000001',
   'Creative Planning team',
   'Access to our Creative Planning team to help plan your day and its special moments',
   1, null, 50, 70),
  ('06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
   'a1630001-0000-4000-8000-000000000005',
   'Vendor meals (2)',
   '2 vendor meals; our team arrives 1 hour before guest arrival',
   2, null, 0, 80)
) as v(package_id, service_category_id, name, client_facing_text, quantity, needed_role, internal_value, sort_order)
where exists (select 1 from public.packages p where p.id = '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1')
  and not exists (
    select 1 from public.package_items pi where pi.package_id = '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1'
  );

-- ========== Toscana Xperience Package (006a8d46) ==========
insert into public.package_items (
  package_id, service_category_id, name, client_facing_text, quantity,
  needed_role, internal_value, sort_order
)
select v.*
from (values
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d'::uuid,
   'a1630001-0000-4000-8000-000000000001'::uuid,
   'Ceremony (1 hour)',
   'Ceremony (1 hour): 30 minute prelude plus a 30 minute ceremony, with mics and music',
   1::numeric, null::text, 100::numeric, 10),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000001',
   'Cocktail hour (1 hour)',
   'Cocktail hour (1 hour)',
   1, null, 100, 20),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000001',
   'Reception (4 hours)',
   'Reception (4 hours)',
   1, null, 200, 30),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000001',
   'Professional DJ/MC',
   'Professional DJ/MC for intros, announcements and the flow of the night',
   1, 'DJ', 400, 40),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000003',
   'Cold spark machines (2)',
   '2 cold spark machines, provided by Villa Toscana through our partnership',
   2, null, 150, 50),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000003',
   'Dancing on the Clouds',
   'Dancing on the Clouds experience',
   1, null, 200, 60),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000002',
   'Digital photo booth',
   'Digital photo booth experience with a digital gallery delivered after the event',
   1, null, 250, 70),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000001',
   'Planning app',
   'Our planning app to upload playlists and manage your timeline and special moments',
   1, null, 50, 80),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000001',
   'Creative Planning team',
   'Our Creative Planning team to help plan your day and its special moments',
   1, null, 50, 90),
  ('006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
   'a1630001-0000-4000-8000-000000000005',
   'Vendor meals (2)',
   '2 vendor meals, and our team arrives 1.5 hours before guests',
   2, null, 0, 100)
) as v(package_id, service_category_id, name, client_facing_text, quantity, needed_role, internal_value, sort_order)
where exists (select 1 from public.packages p where p.id = '006a8d46-9e3d-4b6f-9252-581ebb7eba1d')
  and not exists (
    select 1 from public.package_items pi where pi.package_id = '006a8d46-9e3d-4b6f-9252-581ebb7eba1d'
  );

-- ========== Toscana Xperience Plus Package (98991e22) ==========
insert into public.package_items (
  package_id, service_category_id, name, client_facing_text, quantity,
  needed_role, internal_value, sort_order
)
select v.*
from (values
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f'::uuid,
   'a1630001-0000-4000-8000-000000000001'::uuid,
   'Ceremony (1 hour)',
   'Ceremony (1 hour): 30 minute prelude plus a 30 minute ceremony, with mics and music',
   1::numeric, null::text, 100::numeric, 10),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000001',
   'Cocktail hour (1 hour)',
   'Cocktail hour (1 hour)',
   1, null, 100, 20),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000001',
   'Reception (4 hours)',
   'Reception (4 hours)',
   1, null, 200, 30),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000001',
   'Professional DJ/MC',
   'Professional DJ/MC for intros, announcements and the flow of the night',
   1, 'DJ', 400, 40),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000004',
   'Club Style Lighting Experience',
   'Club Style Lighting Experience (2 Moving Heads & 2 Wash lights) + Lighting Technician',
   1, 'Lighting Technician', 300, 50),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000004',
   'Uplights (15)',
   '15 Uplights',
   15, null, 100, 60),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000003',
   'Cold spark machines (2)',
   '2 cold spark machines, provided by Villa Toscana through our partnership',
   2, null, 150, 70),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000003',
   'Dancing on the Clouds',
   'Dancing on the Clouds experience',
   1, null, 200, 80),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000002',
   'Lux photo booth',
   'Lux photo booth with prints (DSLR camera, backdrop and props)',
   1, null, 300, 90),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000001',
   'Planning app',
   'Our planning app to upload playlists and manage your timeline and special moments',
   1, null, 50, 100),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000001',
   'Creative Planning team',
   'Our Creative Planning team to help plan your day and its special moments',
   1, null, 50, 110),
  ('98991e22-9cb1-4c4f-b88a-577a12b49d0f',
   'a1630001-0000-4000-8000-000000000005',
   'Vendor meals (3)',
   '3 vendor meals, and our team arrives 2 hours before guests',
   3, null, 0, 120)
) as v(package_id, service_category_id, name, client_facing_text, quantity, needed_role, internal_value, sort_order)
where exists (select 1 from public.packages p where p.id = '98991e22-9cb1-4c4f-b88a-577a12b49d0f')
  and not exists (
    select 1 from public.package_items pi where pi.package_id = '98991e22-9cb1-4c4f-b88a-577a12b49d0f'
  );

-- Summary
select p.id, p.name,
  (select count(*)::int from public.package_items pi where pi.package_id = p.id) as item_count
from public.packages p
where p.id in (
  '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1',
  '006a8d46-9e3d-4b6f-9252-581ebb7eba1d',
  '98991e22-9cb1-4c4f-b88a-577a12b49d0f'
)
order by p.name;

commit;
