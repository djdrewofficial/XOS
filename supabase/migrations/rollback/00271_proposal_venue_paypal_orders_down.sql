-- Rollback for 00271_proposal_venue_paypal_orders.sql. NOT a numbered
-- migration — run by hand in the SQL editor if needed.
--
-- Order: redeploy app code that no longer reads paypal_orders /
-- client_venue_* FIRST, then run this.

drop policy if exists paypal_orders_staff_select on public.paypal_orders;
drop table if exists public.paypal_orders;

alter table public.events drop column if exists client_venue_name;
alter table public.events drop column if exists client_venue_address;
alter table public.events drop column if exists client_venue_city;
alter table public.events drop column if exists client_venue_state;
alter table public.events drop column if exists client_venue_zip;
alter table public.events drop column if exists client_venue_lat;
alter table public.events drop column if exists client_venue_lng;
alter table public.events drop column if exists client_venue_place_id;
