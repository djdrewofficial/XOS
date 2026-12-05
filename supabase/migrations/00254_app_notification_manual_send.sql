-- Manual admin broadcasts for couple-app notifications.
-- Extends 00242 so staff can queue freeform pushes to all token holders,
-- selected events, individuals, or themselves — without requiring event membership.
-- Do not apply from this PR environment; commit the file for prod apply later.

-- Broadcasts may have no event context (all-users / individuals / staff test).
alter table app_notification_log
  alter column event_id drop not null;

-- Non-event targets (staff test-to-me, arbitrary auth users) use audience_role = 'user'.
alter table app_notification_log
  drop constraint if exists app_notification_log_audience_role_check;
alter table app_notification_log
  add constraint app_notification_log_audience_role_check
  check (audience_role in ('host', 'guest', 'user'));

alter table app_notification_log
  add column if not exists sent_by_auth_user_id uuid,
  add column if not exists source text not null default 'schedule';

-- Existing rows keep default 'schedule'. New manual/mcp/staff_test/helper/status paths set explicitly.
alter table app_notification_log
  drop constraint if exists app_notification_log_source_check;
alter table app_notification_log
  add constraint app_notification_log_source_check
  check (source in ('schedule', 'status_change', 'helper', 'manual', 'mcp', 'staff_test'));

comment on column app_notification_log.sent_by_auth_user_id is
  'Staff auth user who queued a manual/MCP/staff-test send. Null for scheduled/helper automation.';
comment on column app_notification_log.source is
  'How this row was queued: schedule | status_change | helper | manual | mcp | staff_test.';

create index if not exists app_notif_log_user_global_idx
  on app_notification_log(auth_user_id, status)
  where event_id is null and status in ('queued', 'sent', 'opened');

-- Audit header for each manual/MCP broadcast (one row per send action).
create table if not exists app_notification_broadcasts (
  id                   uuid primary key default gen_random_uuid(),
  title                text not null,
  body                 text not null default '',
  audience             jsonb not null default '{}'::jsonb,
  recipient_count      int not null default 0,
  sent_by_auth_user_id uuid,
  source               text not null default 'manual'
    check (source in ('manual', 'mcp', 'staff_test')),
  tap_action           text not null default 'none'
    check (tap_action in ('tab', 'screen', 'none')),
  tap_tab              text,
  tap_screen_id        uuid references app_notification_screens(id) on delete set null,
  show_as_popup        boolean not null default true,
  send_push            boolean not null default true,
  created_at           timestamptz not null default now()
);

alter table app_notification_log
  add column if not exists broadcast_id uuid references app_notification_broadcasts(id) on delete set null;

create index if not exists app_notif_broadcasts_created_idx
  on app_notification_broadcasts(created_at desc);

alter table app_notification_broadcasts enable row level security;

drop policy if exists app_notif_broadcasts_staff on app_notification_broadcasts;
create policy app_notif_broadcasts_staff on app_notification_broadcasts
  for all using (xos_is_staff()) with check (xos_is_staff());

grant select, insert, update, delete on app_notification_broadcasts to authenticated;
grant all on app_notification_broadcasts to service_role;
