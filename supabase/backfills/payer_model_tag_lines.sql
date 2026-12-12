-- BACKFILL — Who pays (Phase 5). DO NOT auto-apply.
--
-- Lives under supabase/backfills/ (not migrations/) so it is never replayed by
-- the migration chain. Run ONLY after Drew reviews public.payer_model_dry_run()
-- (Settings → Billing partners → Dry-run) and approves this exact change.
-- Take `npm run db:snapshot` first (docs/db-recovery-runbook.md).
--
-- Selects exactly what payer_model_dry_run() lists:
--   1. Legacy venue-paid events at an active venue billing partner →
--      package_payer = venue (that partner), fees_payer = client
--   2. Add-ons on any legacy venue-paid event → payer = client
--   3. Check payments on those partner-venue events → payer = venue
--   4. Electronic payments (Zelle / PayPal / Stripe / card …) on any legacy
--      venue-paid event → payer = client
--   5. Cash, other methods, checks without a partner, and venue-paid events
--      not at a partner venue are LEFT untagged (review lists)
--
-- Idempotent: every statement only touches rows whose payer is still null.
-- Every tagged row has payer_source = 'backfill', so it can be undone with:
--   update events set package_payer = null, package_billing_partner_id = null,
--     package_payer_source = null, package_overridden_by = null,
--     package_override_reason = null, package_overridden_at = null
--     where package_payer_source = 'backfill';
--   (same pattern for fees_*, event_addons.payer*, payments.payer*)
--
-- Requires migrations 00261 + 00262.

begin;

do $guard$
begin
  if not exists (
    select 1 from public.billing_partners
    where kind = 'venue' and is_active and venue_id is not null
  ) then
    raise exception 'payer backfill: no active venue billing partner — apply 00262 first';
  end if;
end
$guard$;

create temporary table _payer_backfill_partner on commit drop as
select distinct on (bp.venue_id) bp.venue_id, bp.id as partner_id
from public.billing_partners bp
where bp.kind = 'venue' and bp.is_active and bp.venue_id is not null
order by bp.venue_id, bp.created_at, bp.id;

create temporary table _payer_backfill_venue_paid on commit drop as
select e.id, e.venue_id, pv.partner_id
from public.events e
left join _payer_backfill_partner pv on pv.venue_id = e.venue_id
where e.archived_at is null
  and coalesce(public.event_financials_hidden_legacy(e.id), false);

-- 1) Package → venue, fees → client (partner-venue events only)
update public.events e
set
  package_payer = 'venue',
  package_billing_partner_id = vp.partner_id,
  package_payer_source = 'backfill',
  package_payer_rule_id = null,
  package_overridden_by = 'backfill',
  package_override_reason = 'Legacy venue-paid → package venue',
  package_overridden_at = now()
from _payer_backfill_venue_paid vp
where vp.id = e.id
  and vp.partner_id is not null
  and e.package_payer is null;

update public.events e
set
  fees_payer = 'client',
  fees_billing_partner_id = null,
  fees_payer_source = 'backfill',
  fees_payer_rule_id = null,
  fees_overridden_by = 'backfill',
  fees_override_reason = 'Legacy venue-paid fees → client',
  fees_overridden_at = now()
from _payer_backfill_venue_paid vp
where vp.id = e.id
  and vp.partner_id is not null
  and e.fees_payer is null;

-- 2) Add-ons → client (all legacy venue-paid events)
update public.event_addons ea
set
  payer = 'client',
  billing_partner_id = null,
  payer_source = 'backfill',
  payer_rule_id = null,
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid add-on → client',
  overridden_at = now()
from _payer_backfill_venue_paid vp
where vp.id = ea.event_id
  and ea.payer is null;

-- 3) Check payments → venue (partner-venue events only)
update public.payments pay
set
  payer = 'venue',
  billing_partner_id = vp.partner_id,
  payer_source = 'backfill',
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid Check → venue',
  overridden_at = now()
from _payer_backfill_venue_paid vp
where vp.id = pay.event_id
  and vp.partner_id is not null
  and pay.deleted_at is null
  and pay.payer is null
  and public.xos_payment_method_kind(pay.method) = 'check';

-- 4) Electronic → client (all legacy venue-paid events)
update public.payments pay
set
  payer = 'client',
  billing_partner_id = null,
  payer_source = 'backfill',
  overridden_by = 'backfill',
  override_reason = 'Legacy venue-paid electronic → client',
  overridden_at = now()
from _payer_backfill_venue_paid vp
where vp.id = pay.event_id
  and pay.deleted_at is null
  and pay.payer is null
  and public.xos_payment_method_kind(pay.method) = 'electronic';

-- Summary of what this run tagged (compare with the dry-run counts).
select 'events.package_payer' as what, count(*) as tagged from public.events where package_payer_source = 'backfill'
union all select 'events.fees_payer', count(*) from public.events where fees_payer_source = 'backfill'
union all select 'event_addons.payer', count(*) from public.event_addons where payer_source = 'backfill'
union all select 'payments.payer venue', count(*) from public.payments where payer_source = 'backfill' and payer = 'venue'
union all select 'payments.payer client', count(*) from public.payments where payer_source = 'backfill' and payer = 'client';

commit;
