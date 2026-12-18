-- Admin notice when a host/partner joins an event in the couple app
-- (xpress-client). Guests are excluded at the TypeScript call sites.
-- Idempotent: safe to re-run. Do not apply from this PR alone without review.

insert into public.notification_types (
  key, label, category, description, staff_title_tpl, staff_body_tpl, href_tpl, sort_order, is_active
) values (
  'client_joined_app',
  'Client joined the app',
  'events',
  'Sent when a client or partner joins an event in the Xpress Entertainment app.',
  'Client joined the app',
  '<client_full_name> joined <event_name>',
  '/events/<event_id>',
  17,
  true
) on conflict (key) do nothing;

insert into public.notification_settings (type_key, audience, is_enabled, in_app, push, email, sms) values
  ('client_joined_app', 'master_admin', true, true, true, false, false),
  ('client_joined_app', 'admin', true, true, true, false, false)
on conflict (type_key, audience) do nothing;
