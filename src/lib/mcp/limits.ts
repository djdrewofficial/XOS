import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_LIMITS, type McpLimits } from "./protocol";

export type McpLimitSettingsRow = {
  mcp_read_per_minute?: number | null;
  mcp_write_per_minute?: number | null;
  mcp_execute_per_minute?: number | null;
  mcp_authfail_per_ip?: number | null;
};

const READ_MIN = 60;
const READ_MAX = 2000;
const WRITE_MIN = 10;
const WRITE_MAX = 500;
const EXECUTE_MIN = 5;
const EXECUTE_MAX = 100;
const AUTHFAIL_MIN = 5;
const AUTHFAIL_MAX = 200;

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const value = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Map company_settings MCP columns onto protocol limits. Missing columns → defaults. */
export function limitsFromSettings(row: McpLimitSettingsRow | null | undefined): McpLimits {
  return {
    windowMs: DEFAULT_LIMITS.windowMs,
    perTokenRead: clamp(row?.mcp_read_per_minute, READ_MIN, READ_MAX, DEFAULT_LIMITS.perTokenRead),
    perToken: clamp(row?.mcp_write_per_minute, WRITE_MIN, WRITE_MAX, DEFAULT_LIMITS.perToken),
    perExecute: clamp(row?.mcp_execute_per_minute, EXECUTE_MIN, EXECUTE_MAX, DEFAULT_LIMITS.perExecute),
    authFailsPerIp: clamp(row?.mcp_authfail_per_ip, AUTHFAIL_MIN, AUTHFAIL_MAX, DEFAULT_LIMITS.authFailsPerIp),
  };
}

export function clampMcpLimitInput(input: {
  read?: unknown;
  write?: unknown;
  execute?: unknown;
  authfail?: unknown;
}): {
  mcp_read_per_minute: number;
  mcp_write_per_minute: number;
  mcp_execute_per_minute: number;
  mcp_authfail_per_ip: number;
} {
  return {
    mcp_read_per_minute: clamp(input.read, READ_MIN, READ_MAX, DEFAULT_LIMITS.perTokenRead),
    mcp_write_per_minute: clamp(input.write, WRITE_MIN, WRITE_MAX, DEFAULT_LIMITS.perToken),
    mcp_execute_per_minute: clamp(input.execute, EXECUTE_MIN, EXECUTE_MAX, DEFAULT_LIMITS.perExecute),
    mcp_authfail_per_ip: clamp(input.authfail, AUTHFAIL_MIN, AUTHFAIL_MAX, DEFAULT_LIMITS.authFailsPerIp),
  };
}

/** Load live MCP rate limits. If migration 00272 is not applied, returns defaults. */
export async function loadMcpLimits(admin: SupabaseClient): Promise<McpLimits> {
  try {
    const { data, error } = await admin
      .from("company_settings")
      .select("mcp_read_per_minute, mcp_write_per_minute, mcp_execute_per_minute, mcp_authfail_per_ip")
      .eq("id", true)
      .maybeSingle();
    if (error || !data) return { ...DEFAULT_LIMITS };
    return limitsFromSettings(data as McpLimitSettingsRow);
  } catch {
    return { ...DEFAULT_LIMITS };
  }
}

export const MCP_LIMIT_BOUNDS = {
  read: { min: READ_MIN, max: READ_MAX, default: DEFAULT_LIMITS.perTokenRead },
  write: { min: WRITE_MIN, max: WRITE_MAX, default: DEFAULT_LIMITS.perToken },
  execute: { min: EXECUTE_MIN, max: EXECUTE_MAX, default: DEFAULT_LIMITS.perExecute },
  authfail: { min: AUTHFAIL_MIN, max: AUTHFAIL_MAX, default: DEFAULT_LIMITS.authFailsPerIp },
} as const;
