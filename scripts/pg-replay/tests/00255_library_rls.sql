-- Real-Postgres assertions for migration 00255 (DJ library + Prep Mode).
-- Run by scripts/pg-replay/replay.sh after every migration has been applied.
-- Everything happens in one transaction that is rolled back at the end.

\set ON_ERROR_STOP 1
begin;

-- ── assertion helpers ─────────────────────────────────────────────────────

create function pg_temp.eq(actual bigint, expected bigint, label text) returns void
language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, actual;
  end if;
end $$;

-- Row count of `q` as role `r` with auth.uid() = `uid` (null = no session).
create function pg_temp.count_as(r text, uid uuid, q text) returns bigint
language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', r);
  execute format('select count(*) from (%s) s', q) into n;
  reset role;
  return n;
end $$;

-- True when `q` run as role `r` fails with a permission error (no grant / RLS).
create function pg_temp.denied(r text, uid uuid, q text) returns boolean
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', r);
  begin
    execute q;
  exception when insufficient_privilege then
    reset role;
    return true;
  end;
  reset role;
  return false;
end $$;

-- SQLSTATE raised by `q` as the current (superuser) role, or 'ok'.
create function pg_temp.sqlstate_of(q text) returns text
language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    return sqlstate;
  end;
  return 'ok';
end $$;

-- ── seed ──────────────────────────────────────────────────────────────────

insert into auth.users (id) values
  ('aaaaaaaa-0000-4000-8000-000000000001'), -- DJ A
  ('aaaaaaaa-0000-4000-8000-000000000002'), -- DJ B
  ('aaaaaaaa-0000-4000-8000-000000000003'), -- admin
  ('aaaaaaaa-0000-4000-8000-000000000004'), -- deactivated DJ
  ('aaaaaaaa-0000-4000-8000-000000000005'), -- client
  ('aaaaaaaa-0000-4000-8000-000000000006'); -- signed-up user with no rows

insert into employees (id, first_name, auth_user_id, permission_tier, is_active) values
  ('eeeeeeee-0000-4000-8000-000000000001', 'DJ A', 'aaaaaaaa-0000-4000-8000-000000000001', 'employee', true),
  ('eeeeeeee-0000-4000-8000-000000000002', 'DJ B', 'aaaaaaaa-0000-4000-8000-000000000002', 'employee', true),
  ('eeeeeeee-0000-4000-8000-000000000003', 'Admin', 'aaaaaaaa-0000-4000-8000-000000000003', 'admin', true),
  ('eeeeeeee-0000-4000-8000-000000000004', 'Gone', 'aaaaaaaa-0000-4000-8000-000000000004', 'employee', false);

insert into accounts (auth_user_id, account_type, employee_id) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'staff', 'eeeeeeee-0000-4000-8000-000000000001'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'staff', 'eeeeeeee-0000-4000-8000-000000000002'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 'staff', 'eeeeeeee-0000-4000-8000-000000000003'),
  ('aaaaaaaa-0000-4000-8000-000000000004', 'staff', 'eeeeeeee-0000-4000-8000-000000000004');

insert into clients (id, first_name) values ('cccccccc-0000-4000-8000-000000000001', 'Client');
insert into accounts (auth_user_id, account_type, client_id) values
  ('aaaaaaaa-0000-4000-8000-000000000005', 'client', 'cccccccc-0000-4000-8000-000000000001');

insert into events (id) values ('dddddddd-0000-4000-8000-000000000001');
insert into planning_sections (id, event_id, title) values
  ('5ec00000-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000001', 'Dinner');
insert into planning_songs (id, event_id, section_id, title) values
  ('50000000-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000001', '5ec00000-0000-4000-8000-000000000001', 'September'),
  ('50000000-0000-4000-8000-000000000002', 'dddddddd-0000-4000-8000-000000000001', '5ec00000-0000-4000-8000-000000000001', 'Shout');

-- One device per DJ (A, B, deactivated), each with a drive, folder, track,
-- play, prep run, match, selection and export.
do $$
declare
  i int;
  emp uuid;
  dev uuid;
  tok uuid;
  drv uuid;
  trk uuid;
  run uuid;
begin
  for i in 1..3 loop
    emp := ('eeeeeeee-0000-4000-8000-00000000000' || case i when 3 then 4 else i end)::uuid;
    dev := ('de000000-0000-4000-8000-00000000000' || i)::uuid;
    tok := ('70000000-0000-4000-8000-00000000000' || i)::uuid;
    drv := ('d0000000-0000-4000-8000-00000000000' || i)::uuid;
    trk := ('7a000000-0000-4000-8000-00000000000' || i)::uuid;
    run := ('9e000000-0000-4000-8000-00000000000' || i)::uuid;
    insert into dj_library_devices (id, employee_id, label) values (dev, emp, 'Mac ' || i);
    insert into dj_library_device_tokens (id, device_id, token_hash, token_prefix)
      values (tok, dev, repeat(i::text, 64), 'xlib_' || i || 'abc');
    insert into dj_library_pairing_codes (employee_id, code_hash, code_prefix, device_label, expires_at)
      values (emp, repeat(chr(96 + i), 64), 'P' || i, 'Mac', now() + interval '15 minutes');
    insert into dj_library_drives (id, device_id, volume_identity_hash, label, is_internal)
      values (drv, dev, repeat(chr(96 + i), 64), 'Internal', true);
    insert into dj_library_folders (drive_id, relative_path) values (drv, 'Music/DJ');
    insert into dj_library_tracks (id, drive_id, relative_path, title)
      values (trk, drv, 'Music/DJ/track' || i || '.mp3', 'September');
    insert into dj_library_play_history (track_id, source_app, played_at, duration_sec)
      values (trk, 'serato', now(), 200);
    insert into dj_library_ingest_batches (device_id, token_id, idempotency_key, request_hash, response)
      values (dev, tok, 'ingest-key-' || i, repeat('f', 64), '{}');
    insert into dj_prep_runs (id, event_id, employee_id, device_id)
      values (run, 'dddddddd-0000-4000-8000-000000000001', emp, dev);
    insert into dj_prep_matches (prep_run_id, planning_song_id, track_id, rank, score)
      values (run, '50000000-0000-4000-8000-000000000001', trk, 1, 90);
    insert into dj_prep_selections (prep_run_id, planning_song_id, track_id, decision)
      values (run, '50000000-0000-4000-8000-000000000001', trk, 'pick');
    insert into dj_prep_exports (prep_run_id, device_id, format, name)
      values (run, dev, 'serato_crate', 'Export ' || i);
  end loop;
end $$;

-- ── RLS: who can read what ────────────────────────────────────────────────

do $$
declare
  t text;
  readable text[] := array[
    'dj_library_devices', 'dj_library_drives', 'dj_library_folders', 'dj_library_tracks',
    'dj_library_play_history', 'dj_prep_runs', 'dj_prep_matches', 'dj_prep_selections',
    'dj_prep_exports'];
  secret text[] := array['dj_library_device_tokens', 'dj_library_pairing_codes', 'dj_library_ingest_batches'];
  dj_a uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  dj_b uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  adm uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
  gone uuid := 'aaaaaaaa-0000-4000-8000-000000000004';
  cli uuid := 'aaaaaaaa-0000-4000-8000-000000000005';
  nobody uuid := 'aaaaaaaa-0000-4000-8000-000000000006';
begin
  foreach t in array readable loop
    perform pg_temp.eq(pg_temp.count_as('authenticated', dj_a, 'select 1 from ' || t), 1, t || ': DJ A sees only own');
    perform pg_temp.eq(pg_temp.count_as('authenticated', dj_b, 'select 1 from ' || t), 1, t || ': DJ B sees only own');
    perform pg_temp.eq(pg_temp.count_as('authenticated', adm, 'select 1 from ' || t), 3, t || ': admin sees all');
    perform pg_temp.eq(pg_temp.count_as('authenticated', gone, 'select 1 from ' || t), 0, t || ': deactivated DJ sees nothing');
    perform pg_temp.eq(pg_temp.count_as('authenticated', cli, 'select 1 from ' || t), 0, t || ': client sees nothing');
    perform pg_temp.eq(pg_temp.count_as('authenticated', nobody, 'select 1 from ' || t), 0, t || ': rowless user sees nothing');
    perform pg_temp.eq(pg_temp.count_as('authenticated', null, 'select 1 from ' || t), 0, t || ': no session sees nothing');
    if not pg_temp.denied('anon', null, 'select 1 from ' || t) then
      raise exception 'FAIL %: anon can select', t;
    end if;
  end loop;

  -- DJ A's rows are exactly DJ A's (not just "one row").
  perform pg_temp.eq(pg_temp.count_as('authenticated', dj_a,
    'select 1 from dj_library_tracks where id = ''7a000000-0000-4000-8000-000000000002'''), 0,
    'DJ A cannot read DJ B track by id');
  perform pg_temp.eq(pg_temp.count_as('authenticated', dj_a,
    'select 1 from dj_prep_matches m join dj_prep_runs r on r.id = m.prep_run_id
      where r.employee_id <> ''eeeeeeee-0000-4000-8000-000000000001'''), 0,
    'DJ A cannot read other DJs'' matches');

  -- Token hashes, pairing codes and batch records are never readable by sessions.
  foreach t in array secret loop
    foreach dj_b in array array[dj_a, adm, cli]::uuid[] loop
      if not pg_temp.denied('authenticated', dj_b, 'select 1 from ' || t) then
        raise exception 'FAIL %: authenticated % can select', t, dj_b;
      end if;
    end loop;
    if not pg_temp.denied('anon', null, 'select 1 from ' || t) then
      raise exception 'FAIL %: anon can select', t;
    end if;
  end loop;
end $$;

-- ── RLS: all writes are server-side (service role) ────────────────────────

do $$
declare
  adm uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
  dj_a uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  who uuid;
  q text;
  writes text[] := array[
    $q$insert into dj_library_devices (employee_id, label) values ('eeeeeeee-0000-4000-8000-000000000001', 'x')$q$,
    $q$update dj_library_devices set label = 'x'$q$,
    $q$delete from dj_library_devices$q$,
    $q$update dj_library_devices set revoked_at = null$q$,
    $q$insert into dj_library_tracks (drive_id, relative_path) values ('d0000000-0000-4000-8000-000000000001', 'Music/x.mp3')$q$,
    $q$update dj_library_tracks set title = 'x'$q$,
    $q$delete from dj_library_tracks$q$,
    $q$update dj_prep_selections set decision = 'skip', track_id = null$q$,
    $q$insert into dj_prep_selections (prep_run_id, planning_song_id, decision) values ('9e000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'skip')$q$,
    $q$delete from dj_prep_runs$q$,
    $q$insert into dj_library_device_tokens (device_id, token_hash, token_prefix) values ('de000000-0000-4000-8000-000000000001', repeat('9', 64), 'xlib_zzz')$q$,
    $q$update dj_library_device_tokens set revoked_at = null$q$,
    $q$insert into dj_library_pairing_codes (employee_id, code_hash, code_prefix, device_label, expires_at) values ('eeeeeeee-0000-4000-8000-000000000001', repeat('9', 64), 'P', 'Mac', now() + interval '1 hour')$q$
  ];
begin
  foreach q in array writes loop
    foreach who in array array[dj_a, adm]::uuid[] loop
      if not pg_temp.denied('authenticated', who, q) then
        raise exception 'FAIL: authenticated % could run: %', who, q;
      end if;
    end loop;
    if not pg_temp.denied('anon', null, q) then
      raise exception 'FAIL: anon could run: %', q;
    end if;
  end loop;
end $$;

-- Helpers are not callable by anon.
do $$
begin
  if not pg_temp.denied('anon', null, 'select public.xos_library_employee_id()') then
    raise exception 'FAIL: anon can call xos_library_employee_id';
  end if;
  if not pg_temp.denied('anon', null, 'select public.xos_is_library_admin()') then
    raise exception 'FAIL: anon can call xos_is_library_admin';
  end if;
end $$;

-- Service role can write (bypasses RLS like Supabase's service_role).
do $$
begin
  perform pg_temp.eq(pg_temp.count_as('service_role', null, 'select 1 from dj_library_device_tokens'), 3,
    'service_role reads tokens');
  set local role service_role;
  update dj_library_devices set label = 'Renamed' where id = 'de000000-0000-4000-8000-000000000001';
  reset role;
end $$;

-- ── RLS is enabled on every new table ─────────────────────────────────────

do $$
declare n int;
begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relkind = 'r'
     and (c.relname like 'dj\_library\_%' or c.relname like 'dj\_prep\_%');
  perform pg_temp.eq(n, 12, 'twelve library tables exist');
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
     and (c.relname like 'dj\_library\_%' or c.relname like 'dj\_prep\_%');
  perform pg_temp.eq(n, 0, 'RLS enabled on all library tables');
  -- No stored host names / absolute paths.
  select count(*) into n from information_schema.columns
   where table_schema = 'public'
     and (table_name like 'dj\_library\_%' or table_name like 'dj\_prep\_%')
     and column_name in ('hostname', 'absolute_path', 'mount_point', 'username', 'home_dir');
  perform pg_temp.eq(n, 0, 'no hostname / absolute path columns');
end $$;

-- ── path CHECK constraints ────────────────────────────────────────────────

do $$
declare
  p text;
  ok_paths text[] := array[
    'Music/DJ/song.mp3', 'Wait....mp3', 'Music/Albums/Home/Library/song.mp3',
    'Music/..hidden/x.mp3', 'Crates/Usersguide.mp3', 'Music/Volume 1/x.mp3'];
  bad_paths text[] := array[
    '/Users/drew/Music/x.mp3', 'Users/drew/Music/x.mp3', 'Volumes/GIG/x.mp3',
    'home/drew/x.mp3', 'private/var/x.mp3', 'Music/../x.mp3', '../x.mp3', './x.mp3',
    'Music/./x.mp3', 'Music/Users/drew/x.mp3', 'DJ/Volumes/GIG/x.mp3', 'users/x.mp3', ''];
begin
  foreach p in array ok_paths loop
    perform pg_temp.eq(
      (pg_temp.sqlstate_of(format(
        'insert into dj_library_tracks (drive_id, relative_path) values (''d0000000-0000-4000-8000-000000000001'', %L)', p))
        = 'ok')::int, 1, 'track path accepted: ' || p);
  end loop;
  foreach p in array bad_paths loop
    perform pg_temp.eq(
      (pg_temp.sqlstate_of(format(
        'insert into dj_library_tracks (drive_id, relative_path) values (''d0000000-0000-4000-8000-000000000001'', %L)', p))
        = '23514')::int, 1, 'track path rejected: ' || p);
    perform pg_temp.eq(
      (pg_temp.sqlstate_of(format(
        'insert into dj_library_folders (drive_id, relative_path) values (''d0000000-0000-4000-8000-000000000001'', %L)', p))
        = '23514')::int, 1, 'folder path rejected: ' || p);
  end loop;
end $$;

-- ── columns the prep/ingest code reads exist with these names ─────────────

do $$
declare
  want text[] := array[
    'planning_sections.id', 'planning_sections.title', 'planning_sections.sort_order',
    'planning_sections.deleted_by_host_at', 'planning_sections.event_id',
    'planning_songs.id', 'planning_songs.event_id', 'planning_songs.section_id',
    'planning_songs.title', 'planning_songs.artist', 'planning_songs.isrc',
    'planning_songs.duration_ms', 'planning_songs.must_play', 'planning_songs.do_not_play',
    'planning_songs.hidden_at', 'planning_songs.sort_order',
    'event_staff.event_id', 'event_staff.employee_id',
    'employees.auth_user_id', 'employees.is_active', 'employees.permission_tier'];
  c text;
begin
  foreach c in array want loop
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = split_part(c, '.', 1) and column_name = split_part(c, '.', 2)
    ) then
      raise exception 'FAIL: column % used by library code does not exist', c;
    end if;
  end loop;
end $$;

-- ── cascades and restricts ────────────────────────────────────────────────

do $$
declare n int;
begin
  -- Employees with devices / prep runs cannot be hard-deleted (deliberate restrict).
  perform pg_temp.eq((pg_temp.sqlstate_of(
    'delete from employees where id = ''eeeeeeee-0000-4000-8000-000000000001''') = '23503')::int, 1,
    'employee delete restricted while devices exist');

  -- Deleting a picked track (manual cleanup, drive delete) must not fail.
  perform pg_temp.eq((pg_temp.sqlstate_of(
    'delete from dj_library_tracks where id = ''7a000000-0000-4000-8000-000000000001''') = 'ok')::int, 1,
    'picked track can be deleted');
  select count(*) into n from dj_prep_selections where prep_run_id = '9e000000-0000-4000-8000-000000000001';
  perform pg_temp.eq(n, 0, 'pick of a deleted track is removed');

  -- Removing a song from the planner removes its matches/selections. (Hosts
  -- normally hide songs; only service_role/staff may hard-delete them.)
  set local role service_role;
  delete from planning_songs where id = '50000000-0000-4000-8000-000000000001';
  reset role;
  select count(*) into n from dj_prep_matches;
  perform pg_temp.eq(n, 0, 'song delete cascades to matches');

  -- Device delete removes everything under it.
  delete from dj_library_devices where id = 'de000000-0000-4000-8000-000000000002';
  select count(*) into n from dj_library_tracks t join dj_library_drives d on d.id = t.drive_id
   where d.device_id = 'de000000-0000-4000-8000-000000000002';
  perform pg_temp.eq(n, 0, 'device delete cascades to tracks');
  select count(*) into n from dj_library_device_tokens where device_id = 'de000000-0000-4000-8000-000000000002';
  perform pg_temp.eq(n, 0, 'device delete cascades to tokens');
  select count(*) into n from dj_prep_runs where device_id = 'de000000-0000-4000-8000-000000000002';
  perform pg_temp.eq(n, 0, 'device delete cascades to prep runs');

  -- Event delete removes its prep runs.
  delete from events where id = 'dddddddd-0000-4000-8000-000000000001';
  select count(*) into n from dj_prep_runs;
  perform pg_temp.eq(n, 0, 'event delete cascades to prep runs');
  select count(*) into n from dj_prep_exports;
  perform pg_temp.eq(n, 0, 'event delete cascades to exports');
  -- The library itself survives event deletion.
  select count(*) into n from dj_library_tracks where id = '7a000000-0000-4000-8000-000000000003';
  perform pg_temp.eq(n, 1, 'library survives event delete');
end $$;

rollback;
