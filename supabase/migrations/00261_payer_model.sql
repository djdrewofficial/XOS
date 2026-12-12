-- 00261 — Who pays (Phase 5 of the event-page redesign).
--
-- Every charge line and payment can be tagged client or venue. Billing partners
-- hold the rules (e.g. Villa Toscana packages → venue, add-ons → client). Feature
-- flag company_settings.payer_model_enabled defaults OFF so every surface keeps
-- today's event_financials_hidden behavior until Drew flips it.
--
-- This migration is additive and writes NO existing event/payment data. A
-- separate dry-run (payer_model_dry_run) and supabase/backfills/ handle tagging.
--
-- DO NOT apply to production without Drew's explicit OK.

-- ---------------------------------------------------------------------------
-- Feature flag
-- ---------------------------------------------------------------------------
alter table public.company_settings
  add column if not exists payer_model_enabled boolean not null default false;

comment on column public.company_settings.payer_model_enabled is
  'When true, who-pays rules drive balances, couple visibility, reminders, and MCP. Off = today''s event_financials_hidden all-or-nothing behavior.';

-- ---------------------------------------------------------------------------
-- Billing partners (venues / planners / companies that can owe Xpress)
-- ---------------------------------------------------------------------------
create table if not exists public.billing_partners (
  id                uuid primary key default gen_random_uuid(),
  kind              text not null check (kind in ('venue','planner','company')),
  name              text not null,
  venue_id          uuid references public.venues(id) on delete set null,
  vendor_id         uuid references public.vendors(id) on delete set null,
  billing_email     text,
  billing_contact   text,
  -- Due after the event by default (net 0). Editable per partner.
  terms_days        int not null default 0 check (terms_days >= 0),
  due_basis         text not null default 'after_event'
                      check (due_basis in ('after_event','on_invoice','net_from_event')),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists billing_partners_venue_idx
  on public.billing_partners (venue_id) where venue_id is not null and is_active;

comment on table public.billing_partners is
  'Who besides the couple can owe Xpress (venue partners, planners, companies).';

-- ---------------------------------------------------------------------------
-- Payer rules (evaluated lowest priority first; first match wins)
-- ---------------------------------------------------------------------------
create table if not exists public.billing_payer_rules (
  id                   uuid primary key default gen_random_uuid(),
  billing_partner_id   uuid not null references public.billing_partners(id) on delete cascade,
  -- When the rule applies (all non-null conditions must match)
  venue_id             uuid references public.venues(id) on delete cascade,
  inquiry_source_id    uuid references public.inquiry_sources(id) on delete cascade,
  -- What it covers
  line_kind            text not null
                         check (line_kind in ('package','addon','overtime','travel','setup_fee','fees','any')),
  package_id           uuid references public.packages(id) on delete cascade,
  package_category_id  uuid references public.package_categories(id) on delete cascade,
  addon_id             uuid references public.addons(id) on delete cascade,
  addon_category_id    uuid references public.addon_categories(id) on delete cascade,
  payer                text not null check (payer in ('client','venue')),
  priority             int not null default 100,
  effective_from       date,
  effective_to         date,
  is_active            boolean not null default true,
  notes                text,
  created_at           timestamptz not null default now()
);

create index if not exists billing_payer_rules_partner_idx
  on public.billing_payer_rules (billing_partner_id, priority)
  where is_active;

comment on table public.billing_payer_rules is
  'Agreement rules: e.g. Villa Toscana Packages category → venue pays; add-ons → client.';

-- ---------------------------------------------------------------------------
-- Purchase orders (venue PO / BEO number + lines)
-- ---------------------------------------------------------------------------
create table if not exists public.billing_orders (
  id                   uuid primary key default gen_random_uuid(),
  event_id             uuid not null references public.events(id) on delete cascade,
  billing_partner_id   uuid references public.billing_partners(id) on delete set null,
  payer                text not null default 'venue' check (payer in ('client','venue')),
  po_number            text,
  status               text not null default 'open'
                         check (status in ('open','invoiced','paid','void')),
  issued_on            date,
  due_on               date,
  source               text not null default 'app' check (source in ('app','mcp','import')),
  created_by           text,
  created_at           timestamptz not null default now(),
  notes                text
);

create index if not exists billing_orders_event_idx on public.billing_orders (event_id);
create unique index if not exists billing_orders_event_po_unique
  on public.billing_orders (event_id, po_number)
  where po_number is not null and status <> 'void';

comment on table public.billing_orders is
  'Venue purchase order / BEO attached to an event. Lines point back via billing_order_id.';

-- ---------------------------------------------------------------------------
-- Payer columns on charge lines (event package + fees)
-- ---------------------------------------------------------------------------
alter table public.events
  add column if not exists package_payer text
    check (package_payer is null or package_payer in ('client','venue')),
  add column if not exists package_billing_partner_id uuid
    references public.billing_partners(id) on delete set null,
  add column if not exists package_payer_source text
    check (package_payer_source is null or package_payer_source in ('rule','override','backfill')),
  add column if not exists package_payer_rule_id uuid
    references public.billing_payer_rules(id) on delete set null,
  add column if not exists package_overridden_by text,
  add column if not exists package_override_reason text,
  add column if not exists package_overridden_at timestamptz,
  add column if not exists fees_payer text
    check (fees_payer is null or fees_payer in ('client','venue')),
  add column if not exists fees_billing_partner_id uuid
    references public.billing_partners(id) on delete set null,
  add column if not exists fees_payer_source text
    check (fees_payer_source is null or fees_payer_source in ('rule','override','backfill')),
  add column if not exists fees_payer_rule_id uuid
    references public.billing_payer_rules(id) on delete set null,
  add column if not exists fees_overridden_by text,
  add column if not exists fees_override_reason text,
  add column if not exists fees_overridden_at timestamptz,
  add column if not exists payer_mode text not null default 'auto'
    check (payer_mode in ('auto','client_all','venue_all')),
  add column if not exists package_billing_order_id uuid
    references public.billing_orders(id) on delete set null;

comment on column public.events.payer_mode is
  'Event-level override: auto = use rules, client_all / venue_all force every line.';

-- ---------------------------------------------------------------------------
-- Payer columns on add-ons
-- ---------------------------------------------------------------------------
alter table public.event_addons
  add column if not exists payer text
    check (payer is null or payer in ('client','venue')),
  add column if not exists billing_partner_id uuid
    references public.billing_partners(id) on delete set null,
  add column if not exists payer_source text
    check (payer_source is null or payer_source in ('rule','override','backfill')),
  add column if not exists payer_rule_id uuid
    references public.billing_payer_rules(id) on delete set null,
  add column if not exists overridden_by text,
  add column if not exists override_reason text,
  add column if not exists overridden_at timestamptz,
  add column if not exists billing_order_id uuid
    references public.billing_orders(id) on delete set null;

create index if not exists event_addons_payer_idx
  on public.event_addons (event_id, payer);

-- ---------------------------------------------------------------------------
-- Payer columns on payments + schedule
-- ---------------------------------------------------------------------------
alter table public.payments
  add column if not exists payer text
    check (payer is null or payer in ('client','venue')),
  add column if not exists billing_partner_id uuid
    references public.billing_partners(id) on delete set null,
  add column if not exists payer_source text
    check (payer_source is null or payer_source in ('rule','override','backfill')),
  add column if not exists overridden_by text,
  add column if not exists override_reason text,
  add column if not exists overridden_at timestamptz;

alter table public.scheduled_payments
  add column if not exists payer text not null default 'client'
    check (payer in ('client','venue')),
  add column if not exists billing_partner_id uuid
    references public.billing_partners(id) on delete set null;

create index if not exists payments_payer_idx
  on public.payments (event_id, payer)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- Flag helper
-- ---------------------------------------------------------------------------
create or replace function public.payer_model_enabled()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select payer_model_enabled from public.company_settings where id = true),
    false
  );
$$;
revoke all on function public.payer_model_enabled() from public, anon;
grant execute on function public.payer_model_enabled() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Resolve who pays a line (rules only — overrides are applied by the caller)
-- ---------------------------------------------------------------------------
create or replace function public.resolve_line_payer(
  p_event_id uuid,
  p_line_kind text,
  p_item_id uuid default null
)
returns table (
  payer text,
  billing_partner_id uuid,
  rule_id uuid,
  rule_notes text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_venue_id uuid;
  v_source_id uuid;
  v_event_date date;
  v_package_id uuid;
  v_package_category_id uuid;
  v_addon_category_id uuid;
  v_payer_mode text;
  r record;
begin
  if p_line_kind is null or p_line_kind not in ('package','addon','overtime','travel','setup_fee','fees','any') then
    raise exception 'resolve_line_payer: invalid line_kind %', p_line_kind;
  end if;

  select e.venue_id, e.inquiry_source_id, e.event_date::date, e.package_id, e.payer_mode,
         p.category_id
    into v_venue_id, v_source_id, v_event_date, v_package_id, v_payer_mode, v_package_category_id
  from public.events e
  left join public.packages p on p.id = e.package_id
  where e.id = p_event_id;

  if not found then
    return query select 'client'::text, null::uuid, null::uuid, 'event not found — default client'::text;
    return;
  end if;

  if v_payer_mode = 'client_all' then
    return query select 'client'::text, null::uuid, null::uuid, 'event payer_mode=client_all'::text;
    return;
  end if;
  if v_payer_mode = 'venue_all' then
    return query
      select 'venue'::text,
             (select bp.id from public.billing_partners bp
               where bp.venue_id = v_venue_id and bp.is_active
               order by bp.created_at limit 1),
             null::uuid,
             'event payer_mode=venue_all'::text;
    return;
  end if;

  if p_line_kind = 'addon' and p_item_id is not null then
    select a.category_id into v_addon_category_id from public.addons a where a.id = p_item_id;
  end if;

  for r in
    select br.id, br.payer, br.billing_partner_id, br.notes, br.priority
    from public.billing_payer_rules br
    where br.is_active
      and (br.effective_from is null or br.effective_from <= coalesce(v_event_date, current_date))
      and (br.effective_to is null or br.effective_to >= coalesce(v_event_date, current_date))
      and (br.venue_id is null or br.venue_id = v_venue_id)
      and (br.inquiry_source_id is null or br.inquiry_source_id = v_source_id)
      and (br.line_kind = 'any' or br.line_kind = p_line_kind
           or (br.line_kind = 'fees' and p_line_kind in ('overtime','travel','setup_fee','fees')))
      and (
        br.package_id is null
        or (p_line_kind = 'package' and br.package_id = coalesce(p_item_id, v_package_id))
      )
      and (
        br.package_category_id is null
        or (p_line_kind = 'package' and br.package_category_id = v_package_category_id)
        -- Uncategorized Toscana: package_id rule handles it; category rule only
        -- matches when category_id is set.
      )
      and (
        br.addon_id is null
        or (p_line_kind = 'addon' and br.addon_id = p_item_id)
      )
      and (
        br.addon_category_id is null
        or (p_line_kind = 'addon' and br.addon_category_id = v_addon_category_id)
      )
    order by br.priority asc, br.created_at asc
    limit 1
  loop
    return query select r.payer::text, r.billing_partner_id, r.id, coalesce(r.notes, 'matched rule')::text;
    return;
  end loop;

  return query select 'client'::text, null::uuid, null::uuid, 'default client'::text;
end;
$$;
revoke all on function public.resolve_line_payer(uuid, text, uuid) from public, anon;
grant execute on function public.resolve_line_payer(uuid, text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Effective payer for a stored line (honors override, else stored, else rules)
-- ---------------------------------------------------------------------------
create or replace function public.effective_line_payer(
  p_stored_payer text,
  p_payer_source text,
  p_event_id uuid,
  p_line_kind text,
  p_item_id uuid default null
)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  r record;
begin
  if p_payer_source = 'override' and p_stored_payer in ('client','venue') then
    return p_stored_payer;
  end if;
  if p_stored_payer in ('client','venue') then
    return p_stored_payer;
  end if;
  -- Untagged: resolve at read time so displays stay correct before backfill.
  select * into r from public.resolve_line_payer(p_event_id, p_line_kind, p_item_id) limit 1;
  return coalesce(r.payer, 'client');
end;
$$;
revoke all on function public.effective_line_payer(text, text, uuid, text, uuid) from public, anon;
grant execute on function public.effective_line_payer(text, text, uuid, text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Triggers: fill payer on insert/update when the flag is on and source is rule
-- ---------------------------------------------------------------------------
create or replace function public.trg_event_addons_set_payer()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r record;
begin
  if not public.payer_model_enabled() then
    return new;
  end if;
  -- Never overwrite a manual / MCP / backfill override.
  if new.payer_source in ('override','backfill') and new.payer is not null then
    return new;
  end if;
  select * into r from public.resolve_line_payer(new.event_id, 'addon', new.addon_id) limit 1;
  new.payer := coalesce(r.payer, 'client');
  new.billing_partner_id := case when r.payer = 'venue' then r.billing_partner_id else null end;
  new.payer_source := 'rule';
  new.payer_rule_id := r.rule_id;
  return new;
end;
$$;

drop trigger if exists event_addons_set_payer on public.event_addons;
create trigger event_addons_set_payer
  before insert or update of addon_id, event_id
  on public.event_addons
  for each row execute function public.trg_event_addons_set_payer();

create or replace function public.trg_events_set_package_payer()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r record;
  fr record;
begin
  if not public.payer_model_enabled() then
    return new;
  end if;

  if new.package_payer_source is distinct from 'override'
     and new.package_payer_source is distinct from 'backfill' then
    if tg_op = 'INSERT'
       or new.package_id is distinct from old.package_id
       or new.venue_id is distinct from old.venue_id
       or new.payer_mode is distinct from old.payer_mode then
      select * into r from public.resolve_line_payer(new.id, 'package', new.package_id) limit 1;
      new.package_payer := coalesce(r.payer, 'client');
      new.package_billing_partner_id := case when r.payer = 'venue' then r.billing_partner_id else null end;
      new.package_payer_source := 'rule';
      new.package_payer_rule_id := r.rule_id;
    end if;
  end if;

  if new.fees_payer_source is distinct from 'override'
     and new.fees_payer_source is distinct from 'backfill' then
    if tg_op = 'INSERT'
       or new.venue_id is distinct from old.venue_id
       or new.payer_mode is distinct from old.payer_mode
       or new.fees_payer is null then
      select * into fr from public.resolve_line_payer(new.id, 'fees', null) limit 1;
      new.fees_payer := coalesce(fr.payer, 'client');
      new.fees_billing_partner_id := case when fr.payer = 'venue' then fr.billing_partner_id else null end;
      new.fees_payer_source := 'rule';
      new.fees_payer_rule_id := fr.rule_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists events_set_package_payer on public.events;
create trigger events_set_package_payer
  before insert or update of package_id, venue_id, payer_mode, inquiry_source_id
  on public.events
  for each row execute function public.trg_events_set_package_payer();

-- ---------------------------------------------------------------------------
-- Compatibility: when flag is on, "all charges venue-paid" replaces hide flag
-- for couple money hiding. When flag is off, keep 00198 behavior unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.event_financials_hidden(p_event_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_flag boolean;
  v_hide boolean;
  v_pkg text;
  v_fees text;
  v_has_client_addon boolean;
begin
  select coalesce(
    (select payer_model_enabled from public.company_settings where id = true),
    false
  ) into v_flag;

  if not v_flag then
    -- Legacy (00198): per-event override, else package / status / type flags.
    select coalesce(
      e.hide_financials,
      coalesce(p.hide_financials, false)
        or coalesce(s.hide_financials, false)
        or coalesce(t.hide_financials, false)
    )
    into v_hide
    from public.events e
    left join public.packages p on p.id = e.package_id
    left join public.event_statuses s on s.id = e.status_id
    left join public.event_types t on t.id = e.event_type_id
    where e.id = p_event_id;
    return coalesce(v_hide, false);
  end if;

  -- Flag on: only hide ALL money when every charge is venue-paid (no client lines).
  select public.effective_line_payer(e.package_payer, e.package_payer_source, e.id, 'package', e.package_id),
         public.effective_line_payer(e.fees_payer, e.fees_payer_source, e.id, 'fees', null)
    into v_pkg, v_fees
  from public.events e
  where e.id = p_event_id;

  if v_pkg is null then
    return false;
  end if;

  select exists (
    select 1
    from public.event_addons ea
    where ea.event_id = p_event_id
      and public.effective_line_payer(ea.payer, ea.payer_source, ea.event_id, 'addon', ea.addon_id) = 'client'
  ) into v_has_client_addon;

  if v_has_client_addon then
    return false;
  end if;
  if coalesce(v_fees, 'client') = 'client' then
    -- Fees exist as client-default; only treat as fully venue-hidden when package
    -- is venue AND there are no client fee amounts. Keep false so couple can see
    -- their side when any client line exists. Pure venue package with $0 fees → hidden.
    return coalesce(v_pkg, 'client') = 'venue';
  end if;
  return coalesce(v_pkg, 'client') = 'venue' and coalesce(v_fees, 'client') = 'venue';
end;
$$;
revoke all on function public.event_financials_hidden(uuid) from public, anon;
grant execute on function public.event_financials_hidden(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Balances by payer (charges − approved payments)
-- ---------------------------------------------------------------------------
create or replace function public.event_balances_by_payer(p_event_id uuid)
returns table (
  payer text,
  billing_partner_id uuid,
  charges numeric,
  paid numeric,
  balance numeric
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_pkg numeric := 0;
  v_pkg_payer text;
  v_pkg_partner uuid;
  v_fees numeric := 0;
  v_fees_payer text;
  v_fees_partner uuid;
  v_setup numeric := 0;
  v_ot numeric := 0;
  v_travel numeric := 0;
  v_disc numeric := 0;
begin
  select
    coalesce(e.package_price_override, e.package_price_locked, p.default_price, 0),
    public.effective_line_payer(e.package_payer, e.package_payer_source, e.id, 'package', e.package_id),
    e.package_billing_partner_id,
    coalesce(e.overtime_fee, 0),
    coalesce(e.travel_fee, 0),
    coalesce(e.discount1_amount, 0) + coalesce(e.discount2_amount, 0),
    public.effective_line_payer(e.fees_payer, e.fees_payer_source, e.id, 'fees', null),
    e.fees_billing_partner_id,
    coalesce(v.setup_fee, 0)
  into v_pkg, v_pkg_payer, v_pkg_partner, v_ot, v_travel, v_disc, v_fees_payer, v_fees_partner, v_setup
  from public.events e
  left join public.packages p on p.id = e.package_id
  left join public.venues v on v.id = e.venue_id
  where e.id = p_event_id;

  if not found then
    return;
  end if;

  v_fees := v_ot + v_travel + v_setup;

  return query
  with lines as (
    select v_pkg_payer as payer, v_pkg_partner as billing_partner_id, v_pkg as amount
    union all
    select v_fees_payer, v_fees_partner, v_fees
    union all
    -- Discounts always reduce the client side unless a future rule says otherwise.
    select 'client'::text, null::uuid, -v_disc
    union all
    select
      public.effective_line_payer(ea.payer, ea.payer_source, ea.event_id, 'addon', ea.addon_id),
      ea.billing_partner_id,
      coalesce(ea.quantity, 1) * coalesce(ea.price_override, ea.price_locked, a.default_price, 0)
    from public.event_addons ea
    left join public.addons a on a.id = ea.addon_id
    where ea.event_id = p_event_id
  ),
  charges as (
    select l.payer, l.billing_partner_id, sum(l.amount)::numeric as charges
    from lines l
    group by l.payer, l.billing_partner_id
  ),
  pays as (
    select
      coalesce(
        pay.payer,
        case
          when public.payer_model_enabled() then null
          else 'client'
        end
      ) as stored_payer,
      pay.billing_partner_id,
      pay.amount,
      pay.method,
      pay.payer_source
    from public.payments pay
    where pay.event_id = p_event_id
      and pay.status = 'approved'
      and pay.deleted_at is null
  ),
  pays_resolved as (
    select
      coalesce(
        p.stored_payer,
        -- Untagged payments: leave to app dry-run / backfill heuristics at write;
        -- at read time default client so we never invent venue tags silently in SQL balances.
        'client'
      ) as payer,
      p.billing_partner_id,
      sum(p.amount)::numeric as paid
    from pays p
    group by 1, 2
  )
  select
    coalesce(c.payer, pr.payer, 'client') as payer,
    coalesce(c.billing_partner_id, pr.billing_partner_id) as billing_partner_id,
    coalesce(c.charges, 0)::numeric as charges,
    coalesce(pr.paid, 0)::numeric as paid,
    (coalesce(c.charges, 0) - coalesce(pr.paid, 0))::numeric as balance
  from charges c
  full outer join pays_resolved pr
    on pr.payer = c.payer
   and pr.billing_partner_id is not distinct from c.billing_partner_id;
end;
$$;
revoke all on function public.event_balances_by_payer(uuid) from public, anon;
grant execute on function public.event_balances_by_payer(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Venue receivables (open venue balances with aging)
-- ---------------------------------------------------------------------------
create or replace view public.venue_receivables as
select
  bp.id as billing_partner_id,
  bp.name as partner_name,
  e.id as event_id,
  e.name as event_name,
  e.event_date,
  e.event_date::date + coalesce(bp.terms_days, 0) as due_on,
  bo.po_number,
  bal.charges as amount,
  bal.paid,
  bal.balance as open_balance,
  case
    when bal.balance <= 0.009 then 'paid'
    when current_date <= (e.event_date::date + coalesce(bp.terms_days, 0)) then 'not_due'
    when current_date - (e.event_date::date + coalesce(bp.terms_days, 0)) <= 30 then '1_30'
    when current_date - (e.event_date::date + coalesce(bp.terms_days, 0)) <= 60 then '31_60'
    else '60_plus'
  end as age_bucket,
  greatest(0, current_date - (e.event_date::date + coalesce(bp.terms_days, 0))) as days_past_due
from public.billing_partners bp
join lateral (
  select e2.id, e2.name, e2.event_date, e2.venue_id, e2.archived_at
  from public.events e2
  where e2.venue_id = bp.venue_id
    and e2.archived_at is null
) e on true
join lateral (
  select *
  from public.event_balances_by_payer(e.id) b
  where b.payer = 'venue'
    and (b.billing_partner_id is null or b.billing_partner_id = bp.id)
) bal on true
left join lateral (
  select bo2.po_number
  from public.billing_orders bo2
  where bo2.event_id = e.id
    and bo2.billing_partner_id = bp.id
    and bo2.status <> 'void'
  order by bo2.created_at desc
  limit 1
) bo on true
where bp.is_active
  and bp.kind = 'venue'
  and bal.balance > 0.009;

comment on view public.venue_receivables is
  'Open venue balances by partner and event, with age buckets for the Receivables page.';

-- ---------------------------------------------------------------------------
-- Dry-run: report what the backfill WOULD do (writes nothing)
-- ---------------------------------------------------------------------------
-- Legacy venue-paid detection used by the dry-run ONLY — never depends on the
-- payer_model_enabled rewrite of event_financials_hidden.
create or replace function public.event_financials_hidden_legacy(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    e.hide_financials,
    coalesce(p.hide_financials, false)
      or coalesce(s.hide_financials, false)
      or coalesce(t.hide_financials, false)
  )
  from public.events e
  left join public.packages p on p.id = e.package_id
  left join public.event_statuses s on s.id = e.status_id
  left join public.event_types t on t.id = e.event_type_id
  where e.id = p_event_id
$$;
revoke all on function public.event_financials_hidden_legacy(uuid) from public, anon;
grant execute on function public.event_financials_hidden_legacy(uuid) to authenticated, service_role;

create or replace function public.payer_model_dry_run()
returns table (
  section text,
  event_id uuid,
  event_name text,
  detail text,
  proposed_payer text,
  amount numeric
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  -- 1) Venue-paid events (legacy flag) → package line would be tagged venue
  return query
  select
    'venue_paid_package'::text,
    e.id,
    e.name,
    'Package would be tagged venue (legacy venue-paid)'::text,
    'venue'::text,
    coalesce(e.package_price_override, e.package_price_locked, p.default_price, 0)::numeric
  from public.events e
  left join public.packages p on p.id = e.package_id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and e.package_payer is null;

  -- 2) Add-ons on those events → client
  return query
  select
    'venue_paid_addon_client'::text,
    e.id,
    e.name,
    format('Add-on %s would be tagged client', coalesce(a.name, ea.addon_id::text)),
    'client'::text,
    (coalesce(ea.quantity, 1) * coalesce(ea.price_override, ea.price_locked, a.default_price, 0))::numeric
  from public.events e
  join public.event_addons ea on ea.event_id = e.id
  left join public.addons a on a.id = ea.addon_id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and ea.payer is null;

  -- 3) Check payments on venue-paid → venue
  return query
  select
    'check_payment_venue'::text,
    e.id,
    e.name,
    format('Check payment %s would be tagged venue', pay.id::text),
    'venue'::text,
    pay.amount::numeric
  from public.events e
  join public.payments pay on pay.event_id = e.id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and pay.deleted_at is null
    and pay.payer is null
    and lower(coalesce(pay.method, '')) = 'check';

  -- 4) Electronic payments on venue-paid → client
  return query
  select
    'electronic_payment_client'::text,
    e.id,
    e.name,
    format('%s payment %s would be tagged client', pay.method, pay.id::text),
    'client'::text,
    pay.amount::numeric
  from public.events e
  join public.payments pay on pay.event_id = e.id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and pay.deleted_at is null
    and pay.payer is null
    and lower(coalesce(pay.method, '')) in ('zelle','paypal','stripe','card','credit card','credit_card');

  -- 5) Cash → review
  return query
  select
    'cash_review'::text,
    e.id,
    e.name,
    format('Cash payment %s needs review', pay.id::text),
    null::text,
    pay.amount::numeric
  from public.events e
  join public.payments pay on pay.event_id = e.id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and pay.deleted_at is null
    and pay.payer is null
    and lower(coalesce(pay.method, '')) = 'cash';

  -- 6) Odd: flagged venue-paid but venue is not a billing partner / not Toscana
  return query
  select
    'odd_venue_review'::text,
    e.id,
    e.name,
    format('Venue-paid flag but venue is %s — review', coalesce(v.name, '(none)')),
    null::text,
    null::numeric
  from public.events e
  left join public.venues v on v.id = e.venue_id
  where e.archived_at is null
    and coalesce(public.event_financials_hidden_legacy(e.id), false)
    and (
      e.venue_id is null
      or not exists (
        select 1 from public.billing_partners bp
        where bp.venue_id = e.venue_id and bp.is_active
      )
    );
end;
$$;
revoke all on function public.payer_model_dry_run() from public, anon;
grant execute on function public.payer_model_dry_run() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.billing_partners enable row level security;
alter table public.billing_payer_rules enable row level security;
alter table public.billing_orders enable row level security;

drop policy if exists billing_partners_staff_all on public.billing_partners;
create policy billing_partners_staff_all on public.billing_partners
  for all to authenticated
  using (public.xos_is_staff())
  with check (public.xos_is_staff());

drop policy if exists billing_payer_rules_staff_all on public.billing_payer_rules;
create policy billing_payer_rules_staff_all on public.billing_payer_rules
  for all to authenticated
  using (public.xos_is_staff())
  with check (public.xos_is_staff());

drop policy if exists billing_orders_staff_all on public.billing_orders;
create policy billing_orders_staff_all on public.billing_orders
  for all to authenticated
  using (public.xos_is_staff())
  with check (public.xos_is_staff());

grant select, insert, update, delete on public.billing_partners to authenticated;
grant select, insert, update, delete on public.billing_payer_rules to authenticated;
grant select, insert, update, delete on public.billing_orders to authenticated;
grant all on public.billing_partners to service_role;
grant all on public.billing_payer_rules to service_role;
grant all on public.billing_orders to service_role;
grant select on public.venue_receivables to authenticated, service_role;
