-- Staff "Log in as" (impersonation) audit + encrypted return-session storage.
--
-- Office staff with employees:edit can temporarily open a real Supabase session
-- as another employee (magic-link mint on the server) to see XOS the way that
-- person does. The actor's own refresh/access tokens are sealed here so Exit
-- restores their session. This never stores the target's password, passkeys,
-- or MFA factors, and never writes staff_trusted_devices for the target.
--
-- Not applied by the agent; Drew applies via Supabase MCP / SQL editor after merge.

create table if not exists public.staff_impersonation_sessions (
  id uuid primary key default gen_random_uuid(),
  actor_employee_id uuid references public.employees (id) on delete set null,
  actor_auth_user_id uuid not null,
  target_employee_id uuid not null references public.employees (id) on delete cascade,
  target_auth_user_id uuid not null,
  actor_label text not null,
  target_label text not null,
  -- AES-GCM blob of the actor's access_token + refresh_token. Service-role only.
  actor_session_cipher text,
  started_at timestamptz not null default pg_catalog.now(),
  ended_at timestamptz,
  end_reason text,
  constraint staff_impersonation_actor_label check (
    char_length(actor_label) between 1 and 200 and actor_label = btrim(actor_label)
  ),
  constraint staff_impersonation_target_label check (
    char_length(target_label) between 1 and 200 and target_label = btrim(target_label)
  ),
  constraint staff_impersonation_end_reason check (
    end_reason is null
    or end_reason in ('returned', 'replaced', 'expired', 'failed_restore', 'signed_out')
  ),
  constraint staff_impersonation_ended_order check (
    ended_at is null or ended_at >= started_at
  )
);

create index if not exists staff_impersonation_sessions_started_idx
  on public.staff_impersonation_sessions (started_at desc);

create index if not exists staff_impersonation_sessions_actor_open_idx
  on public.staff_impersonation_sessions (actor_auth_user_id, started_at desc)
  where ended_at is null;

create index if not exists staff_impersonation_sessions_target_idx
  on public.staff_impersonation_sessions (target_employee_id, started_at desc);

comment on table public.staff_impersonation_sessions is
  'Audit of office "Log in as" sessions. actor_session_cipher restores the admin; never expose to authenticated clients.';
comment on column public.staff_impersonation_sessions.actor_session_cipher is
  'Encrypted actor Supabase tokens. Readable/writable only by service_role.';
comment on column public.staff_impersonation_sessions.end_reason is
  'returned = Exit banner; replaced = new login-as; expired = TTL; failed_restore / signed_out = edge cases.';

alter table public.staff_impersonation_sessions enable row level security;

-- Same posture as staff_trusted_devices: browser clients never see restore tokens.
revoke all on table public.staff_impersonation_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_impersonation_sessions to service_role;
