-- BACKFILL — Who pays (Phase 5). DO NOT auto-apply.
--
-- Lives under supabase/backfills/ (not migrations/) so it is never replayed by
-- pg-replay or applied with normal migrations. Run ONLY after Drew reviews the
-- dry-run report from public.payer_model_dry_run() / Settings → Billing partners
-- → Dry-run backfill.
--
-- What it does (matches payer-rules.md):
--   1. Legacy venue-paid events at a billing-partner venue → package_payer = venue
--   2. Add-ons on those events → payer = client
--   3. Check payments → payer = venue
--   4. Electronic (Zelle/PayPal/Stripe/card) → payer = client
--   5. Cash / odd venues are LEFT alone (review list only)
--
-- Every tagged row uses payer_source = 'backfill' so it can be undone.
-- Requires migrations 00261 + 00262 (billing partner for Villa Toscana).

begin;

create temporary table _payer_backfill_villa on commit drop as
select bp.id as partner_id, bp.venue_id
from public.billing_partners bp
where bp.kind = 'venue' and bp.is_active
  and bp.venue_id = (select id from public.venues where name = 'Villa Toscana Miami' limit 1)
limit 1;

create temporary table _payer_backfill_venue_paid on commit drop as
select e.id, e.venue_id
from public.events e
where e.archived_at is null
  and coalesce(public.event_financials_hidden_legacy(e.id), false);

-- 1) Package lines (only events at the Villa partner venue)
update public.events e
set
  package_payer = 'venue',
  package_billing_partner_id = (select partner_id from _payer_backfill_villa),
  package_payer_source = 'backfill',
  package_payer_rule_id = null,
  package_overridden_by = 'backfill',
  package_override_reason = 'Legacy venue-paid → package venue',
  package_overridden_at = now()
where e.package_payer is null
  and e.id in (
    select vp.id from _payer_backfill_venue_paid vp
    join _payer_backfill_villa v on v.venue_id = vp.venue_id
  );

-- 2) Add-on lines → client (all legacy venue-paid events)
update public.event_addons ea
set
  payer = 'client',
  billing_partner_id = null,
  payer_source = 'backfill',
  payer_rule_id = null,
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid add-on → client',
  overridden_at = now()
where ea.payer is null
  and ea.event_id in (select id from _payer_backfill_venue_paid);

-- 3) Check payments → venue (Villa partner venue only)
update public.payments pay
set
  payer = 'venue',
  billing_partner_id = (select partner_id from _payer_backfill_villa),
  payer_source = 'backfill',
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid Check → venue',
  overridden_at = now()
where pay.deleted_at is null
  and pay.payer is null
  and lower(coalesce(pay.method, '')) = 'check'
  and pay.event_id in (
    select vp.id from _payer_backfill_venue_paid vp
    join _payer_backfill_villa v on v.venue_id = vp.venue_id
  );

-- 4) Electronic → client
update public.payments pay
set
  payer = 'client',
  billing_partner_id = null,
  payer_source = 'backfill',
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid electronic → client',
  overridden_at = now()
where pay.deleted_at is null
  and pay.payer is null
  and lower(coalesce(pay.method, '')) in ('zelle','paypal','stripe','card','credit card','credit_card')
  and pay.event_id in (select id from _payer_backfill_venue_paid);

-- Fees on Villa venue-paid events → client
update public.events e
set
  fees_payer = 'client',
  fees_billing_partner_id = null,
  fees_payer_source = 'backfill',
  fees_overridden_by = 'backfill',
  fees_override_reason = 'Legacy venue-paid fees → client',
  fees_overridden_at = now()
where e.fees_payer is null
  and e.id in (
    select vp.id from _payer_backfill_venue_paid vp
    join _payer_backfill_villa v on v.venue_id = vp.venue_id
  );

commit;
