-- Staff trusted devices ("remember this browser").
--
-- After a passkey or other strong verification, a staff person can choose to
-- trust this browser. The browser holds an HttpOnly opaque cookie; the
-- database stores only a peppered hash of the secret. Middleware accepts a
-- matching, unexpired, unrevoked row as MFA proof for that user so Email /
-- Google / Apple sign-in on the same browser does not keep asking for a
-- passkey. Revoking a row ends trust immediately on the next check.
--
-- Lifetime is enforced by expires_at (app default: 30 days). Apply in the
-- Supabase SQL editor. This file is not applied by the app.

create table public.staff_trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null,
  name text not null,
  user_agent text,
  created_at timestamptz not null default pg_catalog.now(),
  last_used_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint staff_trusted_devices_token_hash check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint staff_trusted_devices_name check (char_length(name) between 1 and 80 and name = btrim(name)),
  constraint staff_trusted_devices_ua check (user_agent is null or char_length(user_agent) <= 300),
  constraint staff_trusted_devices_expiry check (expires_at > created_at)
);

create unique index staff_trusted_devices_token_hash_uidx
  on public.staff_trusted_devices (token_hash);
create index staff_trusted_devices_user_idx
  on public.staff_trusted_devices (user_id, created_at desc);
create index staff_trusted_devices_user_active_idx
  on public.staff_trusted_devices (user_id, expires_at desc)
  where revoked_at is null;

comment on table public.staff_trusted_devices is
  'Remembered staff browsers. Cookie holds device id + secret; only the peppered hash is stored.';
comment on column public.staff_trusted_devices.token_hash is
  'SHA-256 hex of peppered device secret. The raw secret never lands in the database.';
comment on column public.staff_trusted_devices.revoked_at is
  'Set when the person revokes this device or all devices. Null means still trusted until expires_at.';

alter table public.staff_trusted_devices enable row level security;

revoke all on table public.staff_trusted_devices from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_trusted_devices to service_role;

-- Touch last_used_at at most once per 15 minutes so middleware checks stay cheap.
create or replace function public.xos_trusted_device_touch(
  p_id uuid,
  p_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row public.staff_trusted_devices%rowtype;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_row
  from public.staff_trusted_devices
  where id = p_id
    and user_id = p_user_id
    and revoked_at is null
    and expires_at > pg_catalog.now()
  for update;

  if not found then
    return jsonb_build_object('status', 'missing');
  end if;

  if v_row.last_used_at is null
     or v_row.last_used_at < pg_catalog.now() - interval '15 minutes' then
    update public.staff_trusted_devices
    set last_used_at = pg_catalog.now()
    where id = v_row.id;
  end if;

  return jsonb_build_object('status', 'ok');
end;
$function$;

revoke all on function public.xos_trusted_device_touch(uuid, uuid) from public, anon, authenticated;
grant execute on function public.xos_trusted_device_touch(uuid, uuid) to service_role;
