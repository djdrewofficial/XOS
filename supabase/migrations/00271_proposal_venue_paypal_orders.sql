-- 00271 — Audit B1 + P4 (2026-12-15).
--
-- B1: Couple proposal confirm must never UPDATE a shared venues directory row.
--     Store couple-provided venue details on the event (client_venue_*), or
--     create a new one-time venue when the event has none.
--
-- P4: Persist PayPal create-order metadata (base/fee/fee_pct/charged/event/
--     currency) so capture can reject stale orders and recordPaypalPayment can
--     split the fee using the rate frozen at creation — not current settings.
--
-- Do NOT apply this against prod from an agent. Commit the file; apply via the
-- usual migration workflow after review. Rollback:
--   supabase/migrations/rollback/00271_proposal_venue_paypal_orders_down.sql

-- ---------------------------------------------------------------------------
-- B1: event-scoped couple venue corrections (directory stays shared)
-- ---------------------------------------------------------------------------
alter table public.events add column if not exists client_venue_name text;
alter table public.events add column if not exists client_venue_address text;
alter table public.events add column if not exists client_venue_city text;
alter table public.events add column if not exists client_venue_state text;
alter table public.events add column if not exists client_venue_zip text;
alter table public.events add column if not exists client_venue_lat numeric(9,6);
alter table public.events add column if not exists client_venue_lng numeric(9,6);
alter table public.events add column if not exists client_venue_place_id text;

comment on column public.events.client_venue_name is
  'Couple-provided venue name from /proposal — never written to shared venues.';
comment on column public.events.client_venue_address is
  'Couple-provided venue address from /proposal (event-scoped override).';

-- ---------------------------------------------------------------------------
-- P4: immutable PayPal order snapshot at create time
-- ---------------------------------------------------------------------------
create table if not exists public.paypal_orders (
  id uuid primary key default gen_random_uuid(),
  paypal_order_id text not null,
  event_id uuid not null references public.events(id) on delete cascade,
  pay_token uuid not null,
  base_amount numeric(10,2) not null,
  fee_amount numeric(10,2) not null,
  fee_pct numeric(5,2) not null,
  charged_amount numeric(10,2) not null,
  currency text not null default 'USD',
  status text not null default 'created'
    check (status in ('created', 'captured', 'voided', 'stale_rejected')),
  capture_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint paypal_orders_order_id_unique unique (paypal_order_id)
);

create index if not exists paypal_orders_event_id_idx on public.paypal_orders (event_id);
create index if not exists paypal_orders_capture_id_idx
  on public.paypal_orders (capture_id) where capture_id is not null;

comment on table public.paypal_orders is
  'Snapshot of each PayPal order at creation: fee_pct/base/charged are frozen for capture + ledger.';

alter table public.paypal_orders enable row level security;

-- Public pay flow uses the service-role admin client. Staff may read for support.
drop policy if exists paypal_orders_staff_select on public.paypal_orders;
create policy paypal_orders_staff_select on public.paypal_orders
  for select to authenticated
  using (public.xos_is_staff());

grant select on public.paypal_orders to authenticated;
grant all on public.paypal_orders to service_role;
