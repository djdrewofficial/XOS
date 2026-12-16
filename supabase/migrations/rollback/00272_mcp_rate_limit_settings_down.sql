-- Rollback for 00272_mcp_rate_limit_settings.sql. NOT a numbered migration —
-- run by hand in the SQL editor if needed.
--
-- Order: revert/redeploy the app code that reads these columns first (Agent
-- Access rate-limit form + loadMcpLimits), then run this. The app already
-- falls back to compile-time defaults when the columns are missing.

alter table public.company_settings
  drop constraint if exists company_settings_mcp_read_per_minute_check,
  drop constraint if exists company_settings_mcp_write_per_minute_check,
  drop constraint if exists company_settings_mcp_execute_per_minute_check,
  drop constraint if exists company_settings_mcp_authfail_per_ip_check;

alter table public.company_settings
  drop column if exists mcp_read_per_minute,
  drop column if exists mcp_write_per_minute,
  drop column if exists mcp_execute_per_minute,
  drop column if exists mcp_authfail_per_ip;
