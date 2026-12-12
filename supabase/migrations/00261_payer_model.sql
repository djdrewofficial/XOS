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
-- public.event_financials_hidden() is deliberately NOT changed here. Merge tags,
-- reminders, receipts documents, RLS on payments / scheduled_payments /
-- event_addons and event_couple_view all read it and none of them filter per
-- line yet, so redefining it would show venue amounts to couples. Those readers
-- move to per-line payers one at a time in later phases.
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
-- Role helpers
-- ---------------------------------------------------------------------------
-- Office staff: a staff login that is not a field tier (employee / marketing).
create or replace function public.xos_is_office_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and public.xos_is_staff() and not public.xos_is_field_staff();
$$;
revoke all on function public.xos_is_office_staff() from public, anon;
grant execute on function public.xos_is_office_staff() to authenticated, service_role;

-- Owner (master admin) or admin tier — same identity resolution as
-- xos_can_edit_workflows() (00257).
create or replace function public.xos_can_edit_billing()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.xos_is_master() or exists (
    select 1 from employees e
    where (e.auth_user_id = auth.uid()
           or e.id in (select a.employee_id from accounts a
                       where a.auth_user_id = auth.uid() and a.account_type = 'staff'))
      and e.permission_tier = 'admin'
  );
$$;
revoke all on function public.xos_can_edit_billing() from public, anon;
grant execute on function public.xos_can_edit_billing() to authenticated, service_role;

-- Display name for override audit columns, resolved from the session (never from
-- the request body).
create or replace function public.xos_session_actor()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when auth.uid() is null then null
    else coalesce(
      (select nullif(trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')), '')
         from employees e
        where e.auth_user_id = auth.uid()
           or e.id in (select a.employee_id from accounts a
                       where a.auth_user_id = auth.uid() and a.account_type = 'staff')
        limit 1),
      (select u.email from auth.users u where u.id = auth.uid()),
      'user:' || auth.uid()::text
    )
  end;
$$;
revoke all on function public.xos_session_actor() from public, anon, authenticated;
grant execute on function public.xos_session_actor() to service_role;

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
-- One live PO number per event: a retried events_add_purchase_order finds the
-- existing order instead of creating a second one.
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

-- Receivables and the dry run scan events by venue.
create index if not exists events_venue_active_idx
  on public.events (venue_id) where archived_at is null;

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

create index if not exists payments_billing_partner_idx
  on public.payments (billing_partner_id)
  where billing_partner_id is not null and deleted_at is null;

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
-- Payment method → kind. Production spells methods many ways ("Check",
-- "Stripe.Com - Apple Pay", "Zelle - Xpess Acct", "PayPal Invoice", …).
-- ---------------------------------------------------------------------------
create or replace function public.xos_payment_method_kind(p_method text)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select case
    when lower(trim(coalesce(p_method, ''))) like 'check%' then 'check'
    when lower(trim(coalesce(p_method, ''))) like 'cash%' then 'cash'
    when lower(trim(coalesce(p_method, ''))) ~ '^(zelle|paypal|stripe|credit|debit|card|apple pay|google pay|venmo|cash app|ach)'
      then 'electronic'
    else 'other'
  end;
$$;
grant execute on function public.xos_payment_method_kind(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Resolve who pays a line from explicit facts (rules only — overrides are
-- applied by the caller). Triggers pass NEW.* so the answer reflects the row
-- being written, not the stored one.
-- ---------------------------------------------------------------------------
create or replace function public.resolve_line_payer_for(
  p_venue_id uuid,
  p_inquiry_source_id uuid,
  p_event_date date,
  p_package_id uuid,
  p_payer_mode text,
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
  v_package_id uuid;
  v_package_category_id uuid;
  v_addon_category_id uuid;
  r record;
begin
  if p_line_kind is null or p_line_kind not in ('package','addon','overtime','travel','setup_fee','fees','any') then
    raise exception 'resolve_line_payer: invalid line_kind %', p_line_kind;
  end if;

  if coalesce(p_payer_mode, 'auto') = 'client_all' then
    return query select 'client'::text, null::uuid, null::uuid, 'event payer_mode=client_all'::text;
    return;
  end if;
  if p_payer_mode = 'venue_all' then
    return query
      select 'venue'::text,
             (select bp.id from public.billing_partners bp
               where p_venue_id is not null and bp.venue_id = p_venue_id and bp.is_active
               order by bp.created_at, bp.id limit 1),
             null::uuid,
             'event payer_mode=venue_all'::text;
    return;
  end if;

  v_package_id := case when p_line_kind = 'package' then coalesce(p_item_id, p_package_id) else p_package_id end;
  if v_package_id is not null then
    select p.category_id into v_package_category_id from public.packages p where p.id = v_package_id;
  end if;
  if p_line_kind = 'addon' and p_item_id is not null then
    select a.category_id into v_addon_category_id from public.addons a where a.id = p_item_id;
  end if;

  for r in
    select br.id, br.payer, br.billing_partner_id, br.notes
    from public.billing_payer_rules br
    join public.billing_partners bp on bp.id = br.billing_partner_id and bp.is_active
    where br.is_active
      and (br.effective_from is null or br.effective_from <= coalesce(p_event_date, current_date))
      and (br.effective_to is null or br.effective_to >= coalesce(p_event_date, current_date))
      and (br.venue_id is null or br.venue_id = p_venue_id)
      and (br.inquiry_source_id is null or br.inquiry_source_id = p_inquiry_source_id)
      and (br.line_kind = 'any' or br.line_kind = p_line_kind
           or (br.line_kind = 'fees' and p_line_kind in ('overtime','travel','setup_fee','fees')))
      and (br.package_id is null or (p_line_kind = 'package' and br.package_id = v_package_id))
      -- Category rules only match categorized packages; the uncategorized
      -- duplicate Toscana Xpress Package is covered by its own package_id rule.
      and (br.package_category_id is null
           or (p_line_kind = 'package' and br.package_category_id = v_package_category_id))
      and (br.addon_id is null or (p_line_kind = 'addon' and br.addon_id = p_item_id))
      and (br.addon_category_id is null
           or (p_line_kind = 'addon' and br.addon_category_id = v_addon_category_id))
    order by br.priority asc, br.created_at asc, br.id asc
    limit 1
  loop
    return query select r.payer::text,
                        case when r.payer = 'venue' then r.billing_partner_id else null end,
                        r.id,
                        coalesce(r.notes, 'matched rule')::text;
    return;
  end loop;

  return query select 'client'::text, null::uuid, null::uuid, 'default client'::text;
end;
$$;
revoke all on function public.resolve_line_payer_for(uuid, uuid, date, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.resolve_line_payer_for(uuid, uuid, date, uuid, text, text, uuid) to service_role;

-- Resolve against the stored event row.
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
  e record;
begin
  select ev.venue_id, ev.inquiry_source_id, ev.event_date::date as event_date, ev.package_id, ev.payer_mode
    into e
  from public.events ev
  where ev.id = p_event_id;

  if not found then
    if p_line_kind is null or p_line_kind not in ('package','addon','overtime','travel','setup_fee','fees','any') then
      raise exception 'resolve_line_payer: invalid line_kind %', p_line_kind;
    end if;
    return query select 'client'::text, null::uuid, null::uuid, 'event not found — default client'::text;
    return;
  end if;

  return query
    select * from public.resolve_line_payer_for(
      e.venue_id, e.inquiry_source_id, e.event_date, e.package_id, e.payer_mode, p_line_kind, p_item_id);
end;
$$;
revoke all on function public.resolve_line_payer(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.resolve_line_payer(uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Effective payer for a stored line (stored tag wins, else rules at read time)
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
  if p_stored_payer in ('client','venue') then
    return p_stored_payer;
  end if;
  -- Untagged: resolve at read time so displays stay correct before backfill.
  select * into r from public.resolve_line_payer(p_event_id, p_line_kind, p_item_id) limit 1;
  return coalesce(r.payer, 'client');
end;
$$;
revoke all on function public.effective_line_payer(text, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.effective_line_payer(text, text, uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Triggers: fill payer on insert/update when the flag is on and the line is
-- not an override / backfill tag.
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
  -- Never overwrite a manual / MCP override or a backfill tag.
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
revoke all on function public.trg_event_addons_set_payer() from public, anon, authenticated;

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
  v_facts_changed boolean;
begin
  if not public.payer_model_enabled() then
    return new;
  end if;

  v_facts_changed := tg_op = 'INSERT'
    or new.venue_id is distinct from old.venue_id
    or new.payer_mode is distinct from old.payer_mode
    or new.inquiry_source_id is distinct from old.inquiry_source_id
    or new.event_date is distinct from old.event_date;

  if new.package_payer_source is distinct from 'override'
     and new.package_payer_source is distinct from 'backfill' then
    if v_facts_changed or new.package_id is distinct from old.package_id then
      if new.package_id is null then
        new.package_payer := null;
        new.package_billing_partner_id := null;
        new.package_payer_source := null;
        new.package_payer_rule_id := null;
      else
        select * into r from public.resolve_line_payer_for(
          new.venue_id, new.inquiry_source_id, new.event_date::date, new.package_id, new.payer_mode,
          'package', new.package_id) limit 1;
        new.package_payer := coalesce(r.payer, 'client');
        new.package_billing_partner_id := r.billing_partner_id;
        new.package_payer_source := 'rule';
        new.package_payer_rule_id := r.rule_id;
      end if;
    end if;
  end if;

  if new.fees_payer_source is distinct from 'override'
     and new.fees_payer_source is distinct from 'backfill' then
    if v_facts_changed or new.fees_payer is null then
      select * into fr from public.resolve_line_payer_for(
        new.venue_id, new.inquiry_source_id, new.event_date::date, new.package_id, new.payer_mode,
        'fees', null) limit 1;
      new.fees_payer := coalesce(fr.payer, 'client');
      new.fees_billing_partner_id := fr.billing_partner_id;
      new.fees_payer_source := 'rule';
      new.fees_payer_rule_id := fr.rule_id;
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.trg_events_set_package_payer() from public, anon, authenticated;

drop trigger if exists events_set_package_payer on public.events;
create trigger events_set_package_payer
  before insert or update of package_id, venue_id, payer_mode, inquiry_source_id, event_date
  on public.events
  for each row execute function public.trg_events_set_package_payer();

-- ---------------------------------------------------------------------------
-- Override audit: who / when are stamped here from the session, never taken
-- from the request. Service-role writers (MCP, server jobs) have no session, so
-- their overridden_by is kept and only the timestamp is stamped.
-- ---------------------------------------------------------------------------
create or replace function public.trg_payer_override_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_actor text := public.xos_session_actor();
begin
  if tg_table_name = 'events' then
    if new.package_payer_source = 'override'
       and (tg_op = 'INSERT'
            or new.package_payer is distinct from old.package_payer
            or old.package_payer_source is distinct from 'override'
            or new.package_override_reason is distinct from old.package_override_reason) then
      new.package_overridden_at := now();
      new.package_overridden_by := coalesce(v_actor, new.package_overridden_by, 'system');
    end if;
    if new.fees_payer_source = 'override'
       and (tg_op = 'INSERT'
            or new.fees_payer is distinct from old.fees_payer
            or old.fees_payer_source is distinct from 'override'
            or new.fees_override_reason is distinct from old.fees_override_reason) then
      new.fees_overridden_at := now();
      new.fees_overridden_by := coalesce(v_actor, new.fees_overridden_by, 'system');
    end if;
    return new;
  end if;

  -- event_addons / payments share column names.
  if new.payer_source = 'override'
     and (tg_op = 'INSERT'
          or new.payer is distinct from old.payer
          or old.payer_source is distinct from 'override'
          or new.override_reason is distinct from old.override_reason) then
    new.overridden_at := now();
    new.overridden_by := coalesce(v_actor, new.overridden_by, 'system');
  end if;
  return new;
end;
$$;
revoke all on function public.trg_payer_override_audit() from public, anon, authenticated;

drop trigger if exists events_payer_override_audit on public.events;
create trigger events_payer_override_audit
  before insert or update of package_payer, package_payer_source, package_override_reason,
                             fees_payer, fees_payer_source, fees_override_reason
  on public.events
  for each row execute function public.trg_payer_override_audit();

drop trigger if exists event_addons_payer_override_audit on public.event_addons;
create trigger event_addons_payer_override_audit
  before insert or update of payer, payer_source, override_reason
  on public.event_addons
  for each row execute function public.trg_payer_override_audit();

drop trigger if exists payments_payer_override_audit on public.payments;
create trigger payments_payer_override_audit
  before insert or update of payer, payer_source, override_reason
  on public.payments
  for each row execute function public.trg_payer_override_audit();

-- ---------------------------------------------------------------------------
-- Legacy venue-paid flag, frozen for the dry run and backfill so a later
-- redefinition of event_financials_hidden cannot change what they select.
-- ---------------------------------------------------------------------------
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
revoke all on function public.event_financials_hidden_legacy(uuid) from public, anon, authenticated;
grant execute on function public.event_financials_hidden_legacy(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Balances by payer (charges − approved payments). Office staff and service
-- role only. Untagged lines resolve by rule; an untagged Check counts as the
-- venue's only when the event has venue-paid charges, everything else is the
-- client's. Venue rows carry the event venue's partner when the line has none,
-- so charges and venue checks land on the same row.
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
  v_venue_partner uuid;
  v_found boolean;
begin
  if auth.uid() is not null and not public.xos_is_office_staff() then
    raise exception 'event_balances_by_payer: not allowed' using errcode = '42501';
  end if;

  select true,
         (select bp.id from public.billing_partners bp
           where e.venue_id is not null and bp.venue_id = e.venue_id and bp.is_active
           order by bp.created_at, bp.id limit 1)
    into v_found, v_venue_partner
  from public.events e
  where e.id = p_event_id;

  if not coalesce(v_found, false) then
    return;
  end if;

  return query
  with ev as (
    select e.*,
           coalesce(e.package_price_override, e.package_price_locked, p.default_price, 0)::numeric as pkg_amount,
           coalesce(v.setup_fee, 0)::numeric as setup_fee
    from public.events e
    left join public.packages p on p.id = e.package_id
    left join public.venues v on v.id = e.venue_id
    where e.id = p_event_id
  ),
  lines as (
    select public.effective_line_payer(ev.package_payer, ev.package_payer_source, ev.id, 'package', ev.package_id) as payer,
           ev.package_billing_partner_id as partner,
           ev.pkg_amount as amount
    from ev
    where ev.package_id is not null or ev.pkg_amount <> 0
    union all
    select public.effective_line_payer(ev.fees_payer, ev.fees_payer_source, ev.id, 'fees', null),
           ev.fees_billing_partner_id,
           (coalesce(ev.overtime_fee, 0) + coalesce(ev.travel_fee, 0) + ev.setup_fee)::numeric
    from ev
    union all
    select public.effective_line_payer(ea.payer, ea.payer_source, ea.event_id, 'addon', ea.addon_id),
           ea.billing_partner_id,
           (coalesce(ea.quantity, 1) * coalesce(ea.price_override, ea.price_locked, a.default_price, 0))::numeric
    from public.event_addons ea
    left join public.addons a on a.id = ea.addon_id
    where ea.event_id = p_event_id
  ),
  keyed_lines as (
    select l.payer,
           case when l.payer = 'venue' then coalesce(l.partner, v_venue_partner) else null end as partner,
           l.amount
    from lines l
  ),
  gross as (
    select k.payer, k.partner, sum(k.amount)::numeric as charges
    from keyed_lines k
    group by k.payer, k.partner
  ),
  -- Discounts come off the client side; any part larger than the client's own
  -- charges comes off the venue side, so client + venue = the event total.
  disc as (
    select abs(coalesce(ev.discount1_amount, 0) + coalesce(ev.discount2_amount, 0))::numeric as d,
           greatest(coalesce((select sum(g.charges) from gross g where g.payer = 'client'), 0), 0) as cg,
           (select g.partner from gross g where g.payer = 'venue' order by g.partner nulls last limit 1) as vp,
           exists (select 1 from gross g where g.payer = 'venue') as has_venue
    from ev
  ),
  charges as (
    select g.payer, g.partner,
           g.charges
             - case when g.payer = 'client'
                    then case when ds.has_venue then least(ds.d, ds.cg) else ds.d end
                    else 0 end
             - case when g.payer = 'venue' and g.partner is not distinct from ds.vp
                    then greatest(ds.d - ds.cg, 0)
                    else 0 end
             as charges
    from gross g cross join disc ds
    union all
    select 'client'::text, null::uuid, -ds.d
    from disc ds
    where ds.d > 0 and not exists (select 1 from gross g where g.payer = 'client') and not ds.has_venue
  ),
  venue_charged as (
    select coalesce(sum(c.charges) filter (where c.payer = 'venue'), 0) > 0.009 as yes from charges c
  ),
  pays as (
    select
      case
        when pay.payer in ('client','venue') then pay.payer
        when public.xos_payment_method_kind(pay.method) = 'check' and (select yes from venue_charged) then 'venue'
        else 'client'
      end as payer,
      pay.billing_partner_id as partner,
      pay.amount
    from public.payments pay
    where pay.event_id = p_event_id
      and pay.status = 'approved'
      and pay.deleted_at is null
  ),
  paid as (
    select p.payer,
           case when p.payer = 'venue' then coalesce(p.partner, v_venue_partner) else null end as partner,
           sum(p.amount)::numeric as paid
    from pays p
    group by 1, 2
  )
  select
    coalesce(c.payer, pd.payer) as payer,
    coalesce(c.partner, pd.partner) as billing_partner_id,
    round(coalesce(c.charges, 0), 2)::numeric as charges,
    round(coalesce(pd.paid, 0), 2)::numeric as paid,
    round(coalesce(c.charges, 0) - coalesce(pd.paid, 0), 2)::numeric as balance
  from charges c
  full outer join paid pd
    on pd.payer = c.payer
   and pd.partner is not distinct from c.partner;
end;
$$;
revoke all on function public.event_balances_by_payer(uuid) from public, anon;
grant execute on function public.event_balances_by_payer(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Venue receivables (open venue balances with aging). security_invoker so the
-- caller's RLS applies: only office staff can read billing_partners, so nobody
-- else gets rows.
-- ---------------------------------------------------------------------------
drop view if exists public.venue_receivables;
create view public.venue_receivables
with (security_invoker = true)
as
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
join public.events e
  on e.venue_id = bp.venue_id
 and e.archived_at is null
join lateral (
  select *
  from public.event_balances_by_payer(e.id) b
  where b.payer = 'venue'
    and b.billing_partner_id = bp.id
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
  'Open venue balances by partner and event, with age buckets for the Receivables page. Office staff only (security_invoker + billing_partners RLS).';

revoke all on public.venue_receivables from public, anon, authenticated;
grant select on public.venue_receivables to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Dry-run: report what supabase/backfills/payer_model_tag_lines.sql WOULD do,
-- plus the review lists. Read-only (STABLE, selects only). Owner/admin or
-- service role.
-- ---------------------------------------------------------------------------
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
  if auth.uid() is not null and not public.xos_can_edit_billing() then
    raise exception 'payer_model_dry_run: owner or admin only' using errcode = '42501';
  end if;

  return query
  with legacy as (
    select e.id, e.name, e.venue_id, e.package_id, e.package_payer, e.fees_payer,
           e.package_price_override, e.package_price_locked
    from public.events e
    where e.archived_at is null
      and coalesce(public.event_financials_hidden_legacy(e.id), false)
  ),
  partner_venue as (
    select distinct on (bp.venue_id) bp.venue_id, bp.id as partner_id
    from public.billing_partners bp
    where bp.kind = 'venue' and bp.is_active and bp.venue_id is not null
    order by bp.venue_id, bp.created_at, bp.id
  ),
  at_partner as (
    select l.* from legacy l join partner_venue pv on pv.venue_id = l.venue_id
  ),
  legacy_pays as (
    select l.id as event_id, l.name as event_name, l.venue_id, pay.id as payment_id, pay.method, pay.amount,
           public.xos_payment_method_kind(pay.method) as kind
    from legacy l
    join public.payments pay on pay.event_id = l.id
    where pay.deleted_at is null and pay.payer is null
  )
  -- 1) Package → venue (legacy venue-paid at a partner venue)
  select 'venue_paid_package'::text, a.id, a.name,
         'Package would be tagged venue (legacy venue-paid)'::text, 'venue'::text,
         coalesce(a.package_price_override, a.package_price_locked, p.default_price, 0)::numeric
  from at_partner a
  left join public.packages p on p.id = a.package_id
  where a.package_payer is null
  union all
  -- 1b) Fees → client on those events
  select 'venue_paid_fees_client'::text, a.id, a.name,
         'Overtime / travel / setup fee would be tagged client'::text, 'client'::text, null::numeric
  from at_partner a
  where a.fees_payer is null
  union all
  -- 2) Add-ons on any legacy venue-paid event → client
  select 'venue_paid_addon_client'::text, l.id, l.name,
         format('Add-on %s would be tagged client', coalesce(ad.name, ea.addon_id::text)),
         'client'::text,
         (coalesce(ea.quantity, 1) * coalesce(ea.price_override, ea.price_locked, ad.default_price, 0))::numeric
  from legacy l
  join public.event_addons ea on ea.event_id = l.id
  left join public.addons ad on ad.id = ea.addon_id
  where ea.payer is null
  union all
  -- 3) Check payments at a partner venue → venue
  select 'check_payment_venue'::text, lp.event_id, lp.event_name,
         format('%s payment %s would be tagged venue', lp.method, lp.payment_id::text),
         'venue'::text, lp.amount::numeric
  from legacy_pays lp
  join partner_venue pv on pv.venue_id = lp.venue_id
  where lp.kind = 'check'
  union all
  -- 4) Electronic payments → client
  select 'electronic_payment_client'::text, lp.event_id, lp.event_name,
         format('%s payment %s would be tagged client', lp.method, lp.payment_id::text),
         'client'::text, lp.amount::numeric
  from legacy_pays lp
  where lp.kind = 'electronic'
  union all
  -- 5) Cash / other methods → review (left untagged)
  select 'cash_review'::text, lp.event_id, lp.event_name,
         format('%s payment %s needs review', coalesce(lp.method, '(no method)'), lp.payment_id::text),
         null::text, lp.amount::numeric
  from legacy_pays lp
  where lp.kind in ('cash','other')
  union all
  -- 5b) Check payments on venue-paid events that are not at a partner venue → review
  select 'check_review_no_partner'::text, lp.event_id, lp.event_name,
         format('Check payment %s on a venue-paid event without a billing partner — review', lp.payment_id::text),
         null::text, lp.amount::numeric
  from legacy_pays lp
  where lp.kind = 'check'
    and not exists (select 1 from partner_venue pv where pv.venue_id = lp.venue_id)
  union all
  -- 6) Flagged venue-paid but not at a partner venue → review (package left untagged)
  select 'odd_venue_review'::text, l.id, l.name,
         format('Venue-paid flag but venue is %s — review', coalesce(v.name, '(none)')),
         null::text, null::numeric
  from legacy l
  left join public.venues v on v.id = l.venue_id
  where not exists (select 1 from partner_venue pv where pv.venue_id = l.venue_id)
  union all
  -- 7) At a partner venue but not flagged venue-paid → stays client, confirm
  select 'partner_venue_unflagged_review'::text, e.id, e.name,
         'At a billing-partner venue but not venue-paid today — left client, confirm'::text,
         null::text, null::numeric
  from public.events e
  join partner_venue pv on pv.venue_id = e.venue_id
  where e.archived_at is null
    and not coalesce(public.event_financials_hidden_legacy(e.id), false)
  union all
  -- 8) Venue-paid events that already have a client payment schedule → review
  select 'venue_paid_schedule_review'::text, l.id, l.name,
         format('%s scheduled payment row(s) on a venue-paid event — review', count(sp.id)),
         null::text, sum(sp.amount)::numeric
  from legacy l
  join public.scheduled_payments sp on sp.event_id = l.id
  group by l.id, l.name;
end;
$$;
revoke all on function public.payer_model_dry_run() from public, anon;
grant execute on function public.payer_model_dry_run() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS: office staff read; owner/admin edit partners and rules; office staff
-- manage purchase orders. Field staff, couples and guests see nothing.
-- ---------------------------------------------------------------------------
alter table public.billing_partners enable row level security;
alter table public.billing_payer_rules enable row level security;
alter table public.billing_orders enable row level security;

drop policy if exists billing_partners_staff_all on public.billing_partners;
drop policy if exists billing_partners_office_read on public.billing_partners;
drop policy if exists billing_partners_admin_write on public.billing_partners;
create policy billing_partners_office_read on public.billing_partners
  for select to authenticated
  using (public.xos_is_office_staff());
create policy billing_partners_admin_write on public.billing_partners
  for all to authenticated
  using (public.xos_can_edit_billing())
  with check (public.xos_can_edit_billing());

drop policy if exists billing_payer_rules_staff_all on public.billing_payer_rules;
drop policy if exists billing_payer_rules_office_read on public.billing_payer_rules;
drop policy if exists billing_payer_rules_admin_write on public.billing_payer_rules;
create policy billing_payer_rules_office_read on public.billing_payer_rules
  for select to authenticated
  using (public.xos_is_office_staff());
create policy billing_payer_rules_admin_write on public.billing_payer_rules
  for all to authenticated
  using (public.xos_can_edit_billing())
  with check (public.xos_can_edit_billing());

drop policy if exists billing_orders_staff_all on public.billing_orders;
drop policy if exists billing_orders_office_all on public.billing_orders;
create policy billing_orders_office_all on public.billing_orders
  for all to authenticated
  using (public.xos_is_office_staff())
  with check (public.xos_is_office_staff());

revoke all on public.billing_partners from public, anon;
revoke all on public.billing_payer_rules from public, anon;
revoke all on public.billing_orders from public, anon;
grant select, insert, update, delete on public.billing_partners to authenticated;
grant select, insert, update, delete on public.billing_payer_rules to authenticated;
grant select, insert, update, delete on public.billing_orders to authenticated;
grant all on public.billing_partners to service_role;
grant all on public.billing_payer_rules to service_role;
grant all on public.billing_orders to service_role;
