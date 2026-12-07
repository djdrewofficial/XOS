-- DJ music library index + Prep Mode.
--
-- Each DJ owns their own per-computer library. Clients/guests never see these
-- tables. Authenticated staff may SELECT only their own rows (admins see all).
-- All writes go through service-role API routes / server actions.
--
-- Do NOT apply this from the app. Drew reviews and applies it.
-- Rollback note: see apps/library-scanner/README.md § Rollback.

-- ── helpers ────────────────────────────────────────────────────────────────

create or replace function public.xos_library_employee_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select e.id
  from public.employees e
  where e.auth_user_id = (select auth.uid())
    and e.is_active
  limit 1
$$;

revoke all on function public.xos_library_employee_id() from public, anon;
grant execute on function public.xos_library_employee_id() to authenticated, service_role;

create or replace function public.xos_is_library_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select e.permission_tier in ('master_admin', 'admin')
      from public.employees e
      where e.auth_user_id = (select auth.uid())
        and e.is_active
      limit 1
    ),
    false
  )
$$;

revoke all on function public.xos_is_library_admin() from public, anon;
grant execute on function public.xos_is_library_admin() to authenticated, service_role;

create or replace function public.xos_owns_library_employee(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.xos_is_library_admin()
      or (
        p_employee_id is not null
        and p_employee_id = public.xos_library_employee_id()
      )
$$;

revoke all on function public.xos_owns_library_employee(uuid) from public, anon;
grant execute on function public.xos_owns_library_employee(uuid) to authenticated, service_role;

-- ── devices ────────────────────────────────────────────────────────────────

create table public.dj_library_devices (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete restrict,
  label text not null,
  platform text not null default 'macos'
    check (platform = 'macos'),
  app_version text,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dj_library_devices_label_check
    check (char_length(btrim(label)) between 1 and 120),
  constraint dj_library_devices_app_version_check
    check (app_version is null or char_length(app_version) <= 40)
);

create index dj_library_devices_employee_idx
  on public.dj_library_devices (employee_id, created_at desc);
create index dj_library_devices_active_idx
  on public.dj_library_devices (employee_id)
  where revoked_at is null;

comment on table public.dj_library_devices is
  'One Mac install / computer. Each computer is its own library.';

-- ── device tokens (hashed, revocable) ──────────────────────────────────────

create table public.dj_library_device_tokens (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.dj_library_devices (id) on delete cascade,
  token_prefix text not null,
  token_hash text not null unique
    check (token_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null default array['library.ingest', 'library.read_own', 'prep.export']::text[],
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  constraint dj_library_device_tokens_prefix_check
    check (char_length(token_prefix) between 6 and 16)
);

create index dj_library_device_tokens_device_idx
  on public.dj_library_device_tokens (device_id, created_at desc);
create index dj_library_device_tokens_active_idx
  on public.dj_library_device_tokens (revoked_at, expires_at);

comment on table public.dj_library_device_tokens is
  'Device bearer credentials. Raw token shown once; only SHA-256 hex is stored.';

-- ── pairing codes (short-lived, single use) ─────────────────────────────────

create table public.dj_library_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  code_hash text not null unique
    check (code_hash ~ '^[0-9a-f]{64}$'),
  code_prefix text not null,
  device_label text not null default 'Mac',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_device_id uuid references public.dj_library_devices (id) on delete set null,
  constraint dj_library_pairing_codes_expiry
    check (expires_at > created_at),
  constraint dj_library_pairing_codes_label_check
    check (char_length(btrim(device_label)) between 1 and 120)
);

create index dj_library_pairing_codes_employee_idx
  on public.dj_library_pairing_codes (employee_id, created_at desc);
create index dj_library_pairing_codes_open_idx
  on public.dj_library_pairing_codes (expires_at)
  where consumed_at is null;

comment on table public.dj_library_pairing_codes is
  'One-time codes a DJ generates in XOS; the Mac app exchanges them for a device token.';

-- ── drives ─────────────────────────────────────────────────────────────────

create table public.dj_library_drives (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.dj_library_devices (id) on delete cascade,
  volume_identity_hash text not null
    check (volume_identity_hash ~ '^[0-9a-f]{64}$'),
  label text not null,
  is_internal boolean not null default false,
  snapshot_watermark text,
  last_scanned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dj_library_drives_label_check
    check (char_length(btrim(label)) between 1 and 120),
  constraint dj_library_drives_device_volume_uidx
    unique (device_id, volume_identity_hash)
);

create index dj_library_drives_device_idx
  on public.dj_library_drives (device_id);

comment on table public.dj_library_drives is
  'Stable drive identity (hashed volume UUID) + label. Never stores mount points or usernames.';
comment on column public.dj_library_drives.volume_identity_hash is
  'SHA-256 of the volume UUID / stable identity. Absolute paths are forbidden.';

-- ── folders ────────────────────────────────────────────────────────────────

create table public.dj_library_folders (
  id uuid primary key default gen_random_uuid(),
  drive_id uuid not null references public.dj_library_drives (id) on delete cascade,
  relative_path text not null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  constraint dj_library_folders_path_check
    check (
      char_length(relative_path) between 1 and 1000
      and relative_path not like '/%'
      and relative_path !~ '(^|/)\.\.?(/|$)'
      and relative_path !~* '^(users|volumes|home|private|var|tmp|etc|library)(/|$)'
      and relative_path !~* '(^|/)(users|volumes)/'
    ),
  constraint dj_library_folders_drive_path_uidx
    unique (drive_id, relative_path)
);

create index dj_library_folders_drive_idx
  on public.dj_library_folders (drive_id)
  where removed_at is null;

comment on table public.dj_library_folders is
  'Indexed folder roots, relative to the drive root only.';

-- ── tracks ─────────────────────────────────────────────────────────────────

create table public.dj_library_tracks (
  id uuid primary key default gen_random_uuid(),
  drive_id uuid not null references public.dj_library_drives (id) on delete cascade,
  relative_path text not null,
  title text,
  artist text,
  album text,
  genre text,
  musical_key text,
  bpm numeric(8, 3),
  duration_ms int
    check (duration_ms is null or duration_ms >= 0),
  bitrate int
    check (bitrate is null or bitrate >= 0),
  codec text,
  size_bytes bigint
    check (size_bytes is null or size_bytes >= 0),
  isrc text,
  content_hash text
    check (content_hash is null or content_hash ~ '^[0-9a-f]{32,128}$'),
  version_tags text[] not null default '{}',
  play_count_serato int not null default 0
    check (play_count_serato >= 0),
  play_count_rekordbox int not null default 0
    check (play_count_rekordbox >= 0),
  play_count_engine int not null default 0
    check (play_count_engine >= 0),
  play_count_traktor int not null default 0
    check (play_count_traktor >= 0),
  present boolean not null default true,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  removed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint dj_library_tracks_path_check
    check (
      char_length(relative_path) between 1 and 1200
      and relative_path not like '/%'
      and relative_path !~ '(^|/)\.\.?(/|$)'
      and relative_path !~* '^(users|volumes|home|private|var|tmp|etc|library)(/|$)'
      and relative_path !~* '(^|/)(users|volumes)/'
    ),
  constraint dj_library_tracks_drive_path_uidx
    unique (drive_id, relative_path)
);

create index dj_library_tracks_drive_present_idx
  on public.dj_library_tracks (drive_id)
  where present = true and removed_at is null;
create index dj_library_tracks_title_artist_idx
  on public.dj_library_tracks (lower(coalesce(title, '')), lower(coalesce(artist, '')))
  where present = true;
create index dj_library_tracks_isrc_idx
  on public.dj_library_tracks (isrc)
  where isrc is not null and present = true;

comment on table public.dj_library_tracks is
  'Index-only track metadata. Audio never leaves the Mac.';

-- ── play history ───────────────────────────────────────────────────────────

create table public.dj_library_play_history (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.dj_library_tracks (id) on delete cascade,
  source_app text not null default 'serato'
    check (source_app in ('serato', 'rekordbox', 'engine', 'traktor', 'other')),
  played_at timestamptz not null,
  duration_sec int not null
    check (duration_sec > 30),
  created_at timestamptz not null default now(),
  constraint dj_library_play_history_uidx
    unique (track_id, source_app, played_at)
);

create index dj_library_play_history_track_idx
  on public.dj_library_play_history (track_id, played_at desc);

comment on table public.dj_library_play_history is
  'DJ-app play sessions longer than 30 seconds.';

-- ── ingest idempotency ─────────────────────────────────────────────────────

create table public.dj_library_ingest_batches (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.dj_library_devices (id) on delete cascade,
  token_id uuid not null references public.dj_library_device_tokens (id) on delete cascade,
  idempotency_key text not null
    check (char_length(idempotency_key) between 8 and 200),
  request_hash text not null
    check (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb not null,
  action_count int not null default 0
    check (action_count >= 0 and action_count <= 1000),
  created_at timestamptz not null default now(),
  constraint dj_library_ingest_batches_uidx
    unique (device_id, idempotency_key)
);

create index dj_library_ingest_batches_device_idx
  on public.dj_library_ingest_batches (device_id, created_at desc);

comment on table public.dj_library_ingest_batches is
  'First successful ingest response per device + idempotency key.';

-- ── prep runs ──────────────────────────────────────────────────────────────

create table public.dj_prep_runs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete restrict,
  device_id uuid not null references public.dj_library_devices (id) on delete cascade,
  status text not null default 'open'
    check (status in ('open', 'exported', 'archived')),
  matched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dj_prep_runs_event_employee_device_uidx
    unique (event_id, employee_id, device_id)
);

create index dj_prep_runs_event_idx
  on public.dj_prep_runs (event_id, updated_at desc);
create index dj_prep_runs_employee_idx
  on public.dj_prep_runs (employee_id, updated_at desc);

comment on table public.dj_prep_runs is
  'One prep session for an event on one computer.';

-- ── prep matches ───────────────────────────────────────────────────────────

create table public.dj_prep_matches (
  id uuid primary key default gen_random_uuid(),
  prep_run_id uuid not null references public.dj_prep_runs (id) on delete cascade,
  planning_song_id uuid not null references public.planning_songs (id) on delete cascade,
  track_id uuid not null references public.dj_library_tracks (id) on delete cascade,
  score numeric(6, 3) not null
    check (score >= 0 and score <= 100),
  rank int not null
    check (rank >= 1 and rank <= 25),
  reasons jsonb not null default '[]'::jsonb,
  version_label text,
  created_at timestamptz not null default now(),
  constraint dj_prep_matches_uidx
    unique (prep_run_id, planning_song_id, track_id)
);

create index dj_prep_matches_run_song_idx
  on public.dj_prep_matches (prep_run_id, planning_song_id, rank);

comment on table public.dj_prep_matches is
  'Scored local-file candidates per requested song.';

-- ── prep selections ────────────────────────────────────────────────────────

create table public.dj_prep_selections (
  id uuid primary key default gen_random_uuid(),
  prep_run_id uuid not null references public.dj_prep_runs (id) on delete cascade,
  planning_song_id uuid not null references public.planning_songs (id) on delete cascade,
  -- cascade, not set null: a 'pick' row must keep its track (check below), so
  -- set null would make every track/drive/device delete fail.
  track_id uuid references public.dj_library_tracks (id) on delete cascade,
  decision text not null
    check (decision in ('pick', 'skip', 'missing')),
  sort_order int not null default 0,
  notes text,
  updated_at timestamptz not null default now(),
  constraint dj_prep_selections_uidx
    unique (prep_run_id, planning_song_id),
  constraint dj_prep_selections_pick_needs_track
    check (
      (decision = 'pick' and track_id is not null)
      or (decision in ('skip', 'missing'))
    )
);

create index dj_prep_selections_run_idx
  on public.dj_prep_selections (prep_run_id, sort_order);

comment on table public.dj_prep_selections is
  'DJ pick / skip / missing decisions for a prep run.';

-- ── prep exports ───────────────────────────────────────────────────────────

create table public.dj_prep_exports (
  id uuid primary key default gen_random_uuid(),
  prep_run_id uuid not null references public.dj_prep_runs (id) on delete cascade,
  format text not null
    check (format in ('serato_crate', 'm3u8')),
  name text not null,
  track_snapshot jsonb not null default '[]'::jsonb,
  device_id uuid not null references public.dj_library_devices (id) on delete cascade,
  token_id uuid references public.dj_library_device_tokens (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint dj_prep_exports_name_check
    check (char_length(btrim(name)) between 1 and 200)
);

create index dj_prep_exports_run_idx
  on public.dj_prep_exports (prep_run_id, created_at desc);

comment on table public.dj_prep_exports is
  'Audit of ordered selections returned for crate / m3u8 write on the Mac.';

-- ── RLS: enable + deny by default ──────────────────────────────────────────

alter table public.dj_library_devices enable row level security;
alter table public.dj_library_device_tokens enable row level security;
alter table public.dj_library_pairing_codes enable row level security;
alter table public.dj_library_drives enable row level security;
alter table public.dj_library_folders enable row level security;
alter table public.dj_library_tracks enable row level security;
alter table public.dj_library_play_history enable row level security;
alter table public.dj_library_ingest_batches enable row level security;
alter table public.dj_prep_runs enable row level security;
alter table public.dj_prep_matches enable row level security;
alter table public.dj_prep_selections enable row level security;
alter table public.dj_prep_exports enable row level security;

revoke all on table public.dj_library_devices from public, anon, authenticated;
revoke all on table public.dj_library_device_tokens from public, anon, authenticated;
revoke all on table public.dj_library_pairing_codes from public, anon, authenticated;
revoke all on table public.dj_library_drives from public, anon, authenticated;
revoke all on table public.dj_library_folders from public, anon, authenticated;
revoke all on table public.dj_library_tracks from public, anon, authenticated;
revoke all on table public.dj_library_play_history from public, anon, authenticated;
revoke all on table public.dj_library_ingest_batches from public, anon, authenticated;
revoke all on table public.dj_prep_runs from public, anon, authenticated;
revoke all on table public.dj_prep_matches from public, anon, authenticated;
revoke all on table public.dj_prep_selections from public, anon, authenticated;
revoke all on table public.dj_prep_exports from public, anon, authenticated;

grant select on table public.dj_library_devices to authenticated;
grant select on table public.dj_library_drives to authenticated;
grant select on table public.dj_library_folders to authenticated;
grant select on table public.dj_library_tracks to authenticated;
grant select on table public.dj_library_play_history to authenticated;
grant select on table public.dj_prep_runs to authenticated;
grant select on table public.dj_prep_matches to authenticated;
grant select on table public.dj_prep_selections to authenticated;
grant select on table public.dj_prep_exports to authenticated;

-- Tokens, pairing codes, and ingest batches stay service-role only (no SELECT
-- grant to authenticated): hashes must not leak to browser sessions.
grant select, insert, update, delete on table public.dj_library_devices to service_role;
grant select, insert, update, delete on table public.dj_library_device_tokens to service_role;
grant select, insert, update, delete on table public.dj_library_pairing_codes to service_role;
grant select, insert, update, delete on table public.dj_library_drives to service_role;
grant select, insert, update, delete on table public.dj_library_folders to service_role;
grant select, insert, update, delete on table public.dj_library_tracks to service_role;
grant select, insert, update, delete on table public.dj_library_play_history to service_role;
grant select, insert, update, delete on table public.dj_library_ingest_batches to service_role;
grant select, insert, update, delete on table public.dj_prep_runs to service_role;
grant select, insert, update, delete on table public.dj_prep_matches to service_role;
grant select, insert, update, delete on table public.dj_prep_selections to service_role;
grant select, insert, update, delete on table public.dj_prep_exports to service_role;

-- Devices
create policy "library devices select own or admin"
  on public.dj_library_devices
  for select to authenticated
  using (public.xos_owns_library_employee(employee_id));

-- Drives (via device ownership)
create policy "library drives select own or admin"
  on public.dj_library_drives
  for select to authenticated
  using (
    exists (
      select 1 from public.dj_library_devices d
      where d.id = device_id
        and public.xos_owns_library_employee(d.employee_id)
    )
  );

create policy "library folders select own or admin"
  on public.dj_library_folders
  for select to authenticated
  using (
    exists (
      select 1
      from public.dj_library_drives dr
      join public.dj_library_devices d on d.id = dr.device_id
      where dr.id = drive_id
        and public.xos_owns_library_employee(d.employee_id)
    )
  );

create policy "library tracks select own or admin"
  on public.dj_library_tracks
  for select to authenticated
  using (
    exists (
      select 1
      from public.dj_library_drives dr
      join public.dj_library_devices d on d.id = dr.device_id
      where dr.id = drive_id
        and public.xos_owns_library_employee(d.employee_id)
    )
  );

create policy "library play history select own or admin"
  on public.dj_library_play_history
  for select to authenticated
  using (
    exists (
      select 1
      from public.dj_library_tracks t
      join public.dj_library_drives dr on dr.id = t.drive_id
      join public.dj_library_devices d on d.id = dr.device_id
      where t.id = track_id
        and public.xos_owns_library_employee(d.employee_id)
    )
  );

create policy "prep runs select own or admin"
  on public.dj_prep_runs
  for select to authenticated
  using (public.xos_owns_library_employee(employee_id));

create policy "prep matches select own or admin"
  on public.dj_prep_matches
  for select to authenticated
  using (
    exists (
      select 1 from public.dj_prep_runs r
      where r.id = prep_run_id
        and public.xos_owns_library_employee(r.employee_id)
    )
  );

create policy "prep selections select own or admin"
  on public.dj_prep_selections
  for select to authenticated
  using (
    exists (
      select 1 from public.dj_prep_runs r
      where r.id = prep_run_id
        and public.xos_owns_library_employee(r.employee_id)
    )
  );

create policy "prep exports select own or admin"
  on public.dj_prep_exports
  for select to authenticated
  using (
    exists (
      select 1 from public.dj_prep_runs r
      where r.id = prep_run_id
        and public.xos_owns_library_employee(r.employee_id)
    )
  );

-- Explicit deny-style restrictive policies: non-staff never read library data.
create policy "library devices staff only"
  on public.dj_library_devices
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "library drives staff only"
  on public.dj_library_drives
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "library folders staff only"
  on public.dj_library_folders
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "library tracks staff only"
  on public.dj_library_tracks
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "library play history staff only"
  on public.dj_library_play_history
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "prep runs staff only"
  on public.dj_prep_runs
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "prep matches staff only"
  on public.dj_prep_matches
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "prep selections staff only"
  on public.dj_prep_selections
  as restrictive for select to authenticated
  using (public.xos_is_staff());

create policy "prep exports staff only"
  on public.dj_prep_exports
  as restrictive for select to authenticated
  using (public.xos_is_staff());
