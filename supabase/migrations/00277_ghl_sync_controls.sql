-- =============================================================================
-- PROPOSED / UNAPPLIED — DO NOT APPLY until Drew reviews the draft PR.
-- Apply AFTER 00276_sms_consent_hardening.sql.
-- =============================================================================
-- Independent HighLevel sync controls (all default OFF) + consent-sync health
-- timestamps used by the automated SMS staleness gate (CONSENT_SYNC_STALE_MS).

alter table company_settings
  add column if not exists ghl_conversation_sync_enabled boolean not null default false;

alter table company_settings
  add column if not exists ghl_staff_notifications_enabled boolean not null default false;

alter table company_settings
  add column if not exists ghl_camila_enabled boolean not null default false;

alter table company_settings
  add column if not exists ghl_automated_customer_responses_enabled boolean not null default false;

comment on column company_settings.ghl_conversation_sync_enabled is
  'When true, authenticated webhook + /api/cron/sync-inbox may pull GHL conversations silently. Default false.';
comment on column company_settings.ghl_staff_notifications_enabled is
  'When true (and sync enabled), inbound webhook may dispatch staff notifications. Default false.';
comment on column company_settings.ghl_camila_enabled is
  'Future Camila lead agent. Must stay false until deliberately launched. Default false.';
comment on column company_settings.ghl_automated_customer_responses_enabled is
  'Automated customer replies from inbound events. Default false.';

alter table hl_sync_state
  add column if not exists last_consent_sync_at timestamptz;

alter table hl_sync_state
  add column if not exists last_consent_sync_ok boolean;

alter table hl_sync_state
  add column if not exists last_consent_sync_error text;

comment on column hl_sync_state.last_consent_sync_at is
  'Wall time of the last silent conversation/consent sync attempt that completed.';
comment on column hl_sync_state.last_consent_sync_ok is
  'True when the last silent sync finished without error. Automated SMS blocks when false or stale.';
