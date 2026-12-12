-- 00262 — Who pays seed: Villa Toscana Miami billing partner + payer rules.
--
-- Seeds by id (verified against production Dec 12, 2026):
--   venue    ed69948b-54d6-4371-a36a-f20e5f496a0a  Villa Toscana Miami
--   category f70e6042-f9e0-4146-a0be-2bb882cd8f49  Villa Toscana Packages
--            (Toscana Xperience, Toscana Xperience Plus, and the unused
--             categorized Toscana Xpress Package 1bcdc372)
--   package  06788a47-21e8-4c45-95e4-cb4bc3d4a5b1  Toscana Xpress Package, the
--            uncategorized duplicate on ~232 events
-- Does NOT merge packages (Phase 6). Skips quietly when the rows are missing
-- (fresh databases, test replays). Idempotent: rules are keyed by notes.
--
-- DO NOT apply to production without Drew's explicit OK.

do $seed$
declare
  v_venue_id   uuid := 'ed69948b-54d6-4371-a36a-f20e5f496a0a';
  v_cat_id     uuid := 'f70e6042-f9e0-4146-a0be-2bb882cd8f49';
  v_uncat_pkg  uuid := '06788a47-21e8-4c45-95e4-cb4bc3d4a5b1';
  v_partner_id uuid;
begin
  if not exists (select 1 from public.venues where id = v_venue_id) then
    raise notice '00262: Villa Toscana Miami venue not found — skipping seed';
    return;
  end if;
  if not exists (select 1 from public.package_categories where id = v_cat_id) then
    v_cat_id := null;
  end if;
  if not exists (select 1 from public.packages where id = v_uncat_pkg) then
    v_uncat_pkg := null;
  end if;

  select id into v_partner_id
  from public.billing_partners
  where venue_id = v_venue_id and kind = 'venue'
  order by created_at, id
  limit 1;

  if v_partner_id is null then
    insert into public.billing_partners (
      kind, name, venue_id, terms_days, due_basis, is_active
    ) values (
      'venue', 'Villa Toscana Miami', v_venue_id, 0, 'after_event', true
    )
    returning id into v_partner_id;
  end if;

  -- Rule A: packages in the Villa Toscana Packages category → venue
  if v_cat_id is not null and not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id and notes = 'seed:villa-category-packages'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind, package_category_id, payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'package', v_cat_id, 'venue', 10, true, 'seed:villa-category-packages'
    );
  end if;

  -- Rule B: the uncategorized Toscana Xpress Package → venue
  if v_uncat_pkg is not null and not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id and notes = 'seed:villa-uncategorized-toscana-xpress'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind, package_id, payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'package', v_uncat_pkg, 'venue', 15, true, 'seed:villa-uncategorized-toscana-xpress'
    );
  end if;

  -- Rule C: add-ons at this venue → client (per-line overrides cover Villa-paid add-ons)
  if not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id and notes = 'seed:villa-addons-client'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind, payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'addon', 'client', 50, true, 'seed:villa-addons-client'
    );
  end if;

  -- Rule D: overtime / travel / setup fee at this venue → client
  if not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id and notes = 'seed:villa-fees-client'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind, payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'fees', 'client', 60, true, 'seed:villa-fees-client'
    );
  end if;
end
$seed$;
