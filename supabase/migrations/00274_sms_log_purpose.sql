-- Tag SMS outbox rows by purpose (e.g. partner_invite rate limiting).
-- Nullable, no default, no backfill — existing rows stay null.
-- Do not apply this file from the app. Drew reviews it and applies it.

alter table public.sms_log
  add column if not exists purpose text;

comment on column public.sms_log.purpose is
  'Optional send purpose for filtering (e.g. partner_invite). Not shown to recipients.';

-- Cheap partial index for the /api/start/invite hourly cap.
create index if not exists sms_log_partner_invite_event_created_idx
  on public.sms_log (event_id, created_at)
  where purpose = 'partner_invite';
