-- 00262 — Who pays seed: Villa Toscana Miami billing partner + payer rules.
--
-- Looks up venue / category / packages by name (and by null category for the
-- duplicate uncategorized "Toscana Xpress Package"). Does NOT merge packages
-- (Phase 6). Idempotent: re-running updates the partner and upserts rules by notes key.
--
-- DO NOT apply to production without Drew's explicit OK.

do $seed$
declare
  v_venue_id uuid;
  v_cat_id uuid;
  v_uncat_pkg uuid;
  v_partner_id uuid;
begin
  select id into v_venue_id from public.venues where name = 'Villa Toscana Miami' limit 1;
  select id into v_cat_id from public.package_categories where name = 'Villa Toscana Packages' limit 1;
  -- The live uncategorized duplicate used by ~232 events (Phase 6 will merge).
  select id into v_uncat_pkg
  from public.packages
  where name = 'Toscana Xpress Package' and category_id is null
  order by created_at nulls last
  limit 1;

  if v_venue_id is null then
    raise notice '00262: Villa Toscana Miami venue not found — skipping seed';
    return;
  end if;

  select id into v_partner_id
  from public.billing_partners
  where venue_id = v_venue_id and kind = 'venue'
  limit 1;

  if v_partner_id is null then
    insert into public.billing_partners (
      kind, name, venue_id, terms_days, due_basis, is_active
    ) values (
      'venue', 'Villa Toscana Miami', v_venue_id, 0, 'after_event', true
    )
    returning id into v_partner_id;
  else
    update public.billing_partners
    set name = 'Villa Toscana Miami',
        terms_days = coalesce(terms_days, 0),
        due_basis = coalesce(due_basis, 'after_event'),
        is_active = true,
        updated_at = now()
    where id = v_partner_id;
  end if;

  -- Rule A: packages in Villa Toscana Packages category → venue (priority 10)
  if v_cat_id is not null then
    if not exists (
      select 1 from public.billing_payer_rules
      where billing_partner_id = v_partner_id
        and notes = 'seed:villa-category-packages'
    ) then
      insert into public.billing_payer_rules (
        billing_partner_id, venue_id, line_kind, package_category_id,
        payer, priority, is_active, notes
      ) values (
        v_partner_id, v_venue_id, 'package', v_cat_id,
        'venue', 10, true, 'seed:villa-category-packages'
      );
    end if;
  end if;

  -- Rule B: uncategorized Toscana Xpress Package (06788a47…) → venue (priority 15)
  if v_uncat_pkg is not null then
    if not exists (
      select 1 from public.billing_payer_rules
      where billing_partner_id = v_partner_id
        and notes = 'seed:villa-uncategorized-toscana-xpress'
    ) then
      insert into public.billing_payer_rules (
        billing_partner_id, venue_id, line_kind, package_id,
        payer, priority, is_active, notes
      ) values (
        v_partner_id, v_venue_id, 'package', v_uncat_pkg,
        'venue', 15, true, 'seed:villa-uncategorized-toscana-xpress'
      );
    end if;
  end if;

  -- Rule C: explicit add-ons at this venue → client (priority 50)
  if not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id
      and notes = 'seed:villa-addons-client'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind,
      payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'addon',
      'client', 50, true, 'seed:villa-addons-client'
    );
  end if;

  -- Rule D: fees (overtime / travel / setup) at this venue → client (priority 60)
  if not exists (
    select 1 from public.billing_payer_rules
    where billing_partner_id = v_partner_id
      and notes = 'seed:villa-fees-client'
  ) then
    insert into public.billing_payer_rules (
      billing_partner_id, venue_id, line_kind,
      payer, priority, is_active, notes
    ) values (
      v_partner_id, v_venue_id, 'fees',
      'client', 60, true, 'seed:villa-fees-client'
    );
  end if;
end
$seed$;
