-- MCP rate limits editable from Settings → Agent Access.
-- Defaults match src/lib/mcp/protocol.ts DEFAULT_LIMITS.
-- NOT applied by this PR — apply via Supabase MCP apply_migration or the SQL editor.

alter table public.company_settings
  add column if not exists mcp_read_per_minute integer not null default 600,
  add column if not exists mcp_write_per_minute integer not null default 120,
  add column if not exists mcp_execute_per_minute integer not null default 20,
  add column if not exists mcp_authfail_per_ip integer not null default 30;

alter table public.company_settings
  drop constraint if exists company_settings_mcp_read_per_minute_check,
  drop constraint if exists company_settings_mcp_write_per_minute_check,
  drop constraint if exists company_settings_mcp_execute_per_minute_check,
  drop constraint if exists company_settings_mcp_authfail_per_ip_check;

alter table public.company_settings
  add constraint company_settings_mcp_read_per_minute_check
    check (mcp_read_per_minute between 60 and 2000),
  add constraint company_settings_mcp_write_per_minute_check
    check (mcp_write_per_minute between 10 and 500),
  add constraint company_settings_mcp_execute_per_minute_check
    check (mcp_execute_per_minute between 5 and 100),
  add constraint company_settings_mcp_authfail_per_ip_check
    check (mcp_authfail_per_ip between 5 and 200);

comment on column public.company_settings.mcp_read_per_minute is
  'MCP authenticated read calls (tools/list, ping, read-only tools) allowed per token per minute.';
comment on column public.company_settings.mcp_write_per_minute is
  'MCP authenticated write/confirm-preview calls allowed per token per minute.';
comment on column public.company_settings.mcp_execute_per_minute is
  'MCP actual write executions (and confirm previews) allowed per token per minute.';
comment on column public.company_settings.mcp_authfail_per_ip is
  'Failed MCP bearer auth attempts allowed per client IP per minute.';
