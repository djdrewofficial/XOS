-- BACKFILL — Merge duplicate Toscana Xpress Package rows (Phase 6).
-- DO NOT auto-apply. Review first with:
--   select public.duplicate_toscana_xpress_dry_run();
-- Take `npm run db:snapshot` first.
--
-- Keep:  06788a47-21e8-4c45-95e4-cb4bc3d4a5b1  (uncategorized, ~232 events)
-- Archive: 1bcdc372-8504-46a0-ba5b-d746d69e403e (Villa Toscana Packages, 0 events)
-- Category: f70e6042-f9e0-4146-a0be-2bb882cd8f49
--
-- Plan:
--   1. Copy package_addon_defaults from archive → keep when keep lacks that addon
--      (Cold Sparks x2, Basic Dance Floor Lighting).
--   2. Put keep into Villa Toscana Packages category.
--   3. Deactivate archive (is_active = false). Do NOT repoint events.
-- Phase 5 payer rules: category rule still matches keep after step 2; the
-- uncategorized-package rule becomes redundant but still correct if left alone.
-- Requires migrations 00261/00262/00263. Only fills empty fields / inactive flag.

begin;

do $guard$
declare
  v_keep uuid := '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1';
  v_drop uuid := '1bcdc372-8504-46a0-ba5b-d746d69e403e';
  v_cat  uuid := 'f70e6042-f9e0-4146-a0be-2bb882cd8f49';
  v_events int;
begin
  if not exists (select 1 from public.packages where id = v_keep) then
    raise exception 'duplicate cleanup: keep package % missing', v_keep;
  end if;
  if not exists (select 1 from public.packages where id = v_drop) then
    raise notice 'duplicate cleanup: archive package missing — nothing to do';
    return;
  end if;
  if not exists (select 1 from public.package_categories where id = v_cat) then
    raise exception 'duplicate cleanup: Villa Toscana Packages category % missing', v_cat;
  end if;

  select count(*)::int into v_events from public.events where package_id = v_drop;
  if v_events > 0 then
    raise exception 'duplicate cleanup: archive package still has % events — abort', v_events;
  end if;
end
$guard$;

-- 1) Move missing addon defaults from archive → keep
insert into public.package_addon_defaults (package_id, addon_id, quantity)
select '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1', d.addon_id, d.quantity
from public.package_addon_defaults d
where d.package_id = '1bcdc372-8504-46a0-ba5b-d746d69e403e'
  and not exists (
    select 1 from public.package_addon_defaults k
    where k.package_id = '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1'
      and k.addon_id = d.addon_id
  );

delete from public.package_addon_defaults
where package_id = '1bcdc372-8504-46a0-ba5b-d746d69e403e';

-- 2) Categorize the in-use package (only when still uncategorized)
update public.packages
set category_id = 'f70e6042-f9e0-4146-a0be-2bb882cd8f49'
where id = '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1'
  and category_id is null;

-- 3) Deactivate the unused duplicate (idempotent)
update public.packages
set is_active = false
where id = '1bcdc372-8504-46a0-ba5b-d746d69e403e'
  and is_active = true;

-- Summary
select 'keep' as which, id, name, category_id, is_active,
  (select count(*)::int from public.events e where e.package_id = p.id) as events,
  (select count(*)::int from public.package_addon_defaults d where d.package_id = p.id) as addon_defaults
from public.packages p where p.id = '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1'
union all
select 'archive', id, name, category_id, is_active,
  (select count(*)::int from public.events e where e.package_id = p.id),
  (select count(*)::int from public.package_addon_defaults d where d.package_id = p.id)
from public.packages p where p.id = '1bcdc372-8504-46a0-ba5b-d746d69e403e';

commit;
