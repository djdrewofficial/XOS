import { redirect } from "next/navigation";
import { getMe } from "@/lib/auth";
import { Section, Row, Note } from "@/components/SettingsForm";
import SaveButton from "@/components/SaveButton";
import { MCP_LIMIT_BOUNDS, limitsFromSettings } from "@/lib/mcp/limits";
import { formatMcpScopeLabels } from "@/lib/mcp/scopes";
import { createAdminClient } from "@/lib/supabase/admin";
import { saveMcpRateLimits } from "./actions";
import {
  ApprovalCard,
  EditScopesForm,
  HelpersSkipToggle,
  MintForm,
  RevokeButton,
  RotateForm,
  TrustedAgentToggle,
} from "./McpAdmin";

export const dynamic = "force-dynamic";

type TokenRow = {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  overlap_until: string | null;
  helpers_skip_xos_approval?: boolean | null;
  auto_approve?: boolean | null;
  auth_kind?: string | null;
  oauth_client_name?: string | null;
  oauth_client_id?: string | null;
  approved_by?: string | null;
};

type AuditRow = {
  id: number;
  created_at: string;
  token_name: string | null;
  tool_name: string | null;
  status: string;
  args_redacted: unknown;
  confirmation_id: string | null;
};

const TOKEN_COLS =
  "id, name, token_prefix, scopes, created_at, last_used_at, expires_at, revoked_at, overlap_until";
const OAUTH_COLS = `${TOKEN_COLS}, helpers_skip_xos_approval, auto_approve, auth_kind, oauth_client_name, oauth_client_id, approved_by`;

export default async function McpSettingsPage() {
  const me = await getMe();
  if (!me || me.role !== "master_admin") redirect("/no-access");

  let tokens: TokenRow[] = [];
  let setupNeeded = false;
  let helpersSkipReady = false;
  let autoApproveReady = false;
  let oauthReady = false;
  try {
    const admin = createAdminClient();
    const withOauth = await admin
      .from("mcp_service_tokens")
      .select(OAUTH_COLS)
      .order("created_at", { ascending: false });
    if (!withOauth.error) {
      tokens = (withOauth.data ?? []) as TokenRow[];
      helpersSkipReady = true;
      autoApproveReady = true;
      oauthReady = true;
    } else {
      const withBoth = await admin
        .from("mcp_service_tokens")
        .select(`${TOKEN_COLS}, helpers_skip_xos_approval, auto_approve`)
        .order("created_at", { ascending: false });
      if (!withBoth.error) {
        tokens = (withBoth.data ?? []) as TokenRow[];
        helpersSkipReady = true;
        autoApproveReady = true;
      } else {
        const withHelpers = await admin
          .from("mcp_service_tokens")
          .select(`${TOKEN_COLS}, helpers_skip_xos_approval`)
          .order("created_at", { ascending: false });
        if (!withHelpers.error) {
          tokens = (withHelpers.data ?? []) as TokenRow[];
          helpersSkipReady = true;
        } else {
          const fallback = await admin
            .from("mcp_service_tokens")
            .select(TOKEN_COLS)
            .order("created_at", { ascending: false });
          if (fallback.error) setupNeeded = true;
          else tokens = (fallback.data ?? []) as TokenRow[];
        }
      }
    }
  } catch {
    setupNeeded = true;
  }

  const serviceTokens = tokens.filter((token) => (token.auth_kind ?? "service") === "service");
  const oauthConnections = tokens.filter((token) => token.auth_kind === "oauth");
  const activeService = serviceTokens.filter((token) => !token.revoked_at);

  let pending: { id: string; tool_name: string; preview: unknown }[] = [];
  let approvalReady = !setupNeeded;
  if (!setupNeeded) {
    const { data, error } = await createAdminClient()
      .from("mcp_confirmations")
      .select("id, tool_name, preview, expires_at, used_at, rejected_at")
      .is("used_at", null)
      .is("rejected_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) approvalReady = false;
    else pending = (data ?? []) as { id: string; tool_name: string; preview: unknown }[];
  }

  let recentActivity: AuditRow[] = [];
  if (!setupNeeded) {
    const { data } = await createAdminClient()
      .from("mcp_audit_log")
      .select("id, created_at, token_name, tool_name, status, args_redacted, confirmation_id")
      .in("status", ["ok", "begun", "completed", "confirmation_required", "error", "failed"])
      .order("created_at", { ascending: false })
      .limit(40);
    recentActivity = ((data ?? []) as AuditRow[]).filter((row) => {
      if (!row.tool_name || row.tool_name === "initialize" || row.tool_name === "tools/list" || row.tool_name === "ping") {
        return false;
      }
      return ["ok", "begun", "completed", "confirmation_required", "error", "failed"].includes(row.status);
    }).slice(0, 25);
  }

  let rateLimitsReady = false;
  let rateLimits = limitsFromSettings(null);
  if (!setupNeeded) {
    const { data, error } = await createAdminClient()
      .from("company_settings")
      .select("mcp_read_per_minute, mcp_write_per_minute, mcp_execute_per_minute, mcp_authfail_per_ip")
      .eq("id", true)
      .maybeSingle();
    if (!error && data) {
      rateLimitsReady = true;
      rateLimits = limitsFromSettings(data);
    }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="page-title mb-1">Agent Access</h1>
        <p className="text-sm text-zinc-500">
          Service tokens for bots, and OAuth connections from staff sign-in (Connect in an AI app). OAuth acts as that person&apos;s XOS role. Secrets and codes are stored only as hashes.
        </p>
      </div>

      {setupNeeded ? (
        <div className="card p-5">
          <h2 className="card-title">One-time setup needed</h2>
          <p className="text-sm text-zinc-600">
            Apply <code>supabase/migrations/00219_mcp_service_access.sql</code> before creating tokens. This page does not apply it.
          </p>
        </div>
      ) : (
        <>
          {!helpersSkipReady ? (
            <div className="card p-4 text-sm text-zinc-600">
              Helper direct-run needs migration <code>00225_mcp_helpers_skip_xos_approval.sql</code> before the per-token toggle appears. This page does not apply it.
            </div>
          ) : null}
          {!autoApproveReady ? (
            <div className="card p-4 text-sm text-zinc-600">
              Trusted agent needs migration <code>00227_mcp_auto_approve.sql</code> before the per-token toggle appears. This page does not apply it.
            </div>
          ) : null}
          {!oauthReady ? (
            <div className="card p-4 text-sm text-zinc-600">
              OAuth Connect needs migration <code>00235_mcp_oauth.sql</code>. This page does not apply it.
            </div>
          ) : (
            <div className="card overflow-hidden">
              <div className="border-b border-zinc-200 px-4 py-3">
                <h2 className="card-title">OAuth connections</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  Each row is a staff member who clicked Connect in an AI app. Permissions match their XOS role. Revoke ends access immediately.
                </p>
              </div>
              <table className="w-full text-sm">
                <thead className="table-head text-left">
                  <tr>
                    <th className="px-3 py-2">Person</th>
                    <th className="px-3 py-2">Client</th>
                    <th className="px-3 py-2">Last used</th>
                    <th className="px-3 py-2">Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {oauthConnections.map((token) => (
                    <tr key={token.id} className="border-t border-zinc-200 align-top">
                      <td className="px-3 py-2">
                        <div>{token.name}</div>
                        <div className="mt-1 text-[11px] text-zinc-400">
                          Connected {new Date(token.created_at).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs">{token.oauth_client_name || token.oauth_client_id || "—"}</td>
                      <td className="px-3 py-2">{token.last_used_at ? new Date(token.last_used_at).toLocaleString() : "Never"}</td>
                      <td className="px-3 py-2">{statusLabel(token)}</td>
                      <td className="px-3 py-2">{token.revoked_at ? null : <RevokeButton id={token.id} />}</td>
                    </tr>
                  ))}
                  {oauthConnections.length === 0 ? (
                    <tr><td colSpan={5} className="px-3 py-4 text-zinc-500">No OAuth connections yet.</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="border-b border-zinc-200 px-4 py-3">
              <h2 className="card-title">Service tokens</h2>
              <p className="mt-1 text-xs text-zinc-500">
                Long-lived bearer secrets for bots that cannot do OAuth Connect. Shown once at mint.
              </p>
            </div>
            <table className="w-full text-sm">
              <thead className="table-head text-left">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Scopes</th>
                  <th className="px-3 py-2">Trust</th>
                  <th className="px-3 py-2">Helpers</th>
                  <th className="px-3 py-2">Last used</th>
                  <th className="px-3 py-2">Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {serviceTokens.map((token) => (
                  <tr key={token.id} className="border-t border-zinc-200 align-top">
                    <td className="px-3 py-2">
                      <div>{token.name}</div>
                      <div className="mt-1 font-mono text-[11px] text-zinc-400">{token.token_prefix}…</div>
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <div>{formatMcpScopeLabels(token.scopes ?? [])}</div>
                      {!token.revoked_at ? (
                        <div className="mt-2">
                          <EditScopesForm id={token.id} scopes={token.scopes ?? []} />
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      {!token.revoked_at && autoApproveReady ? (
                        <TrustedAgentToggle id={token.id} enabled={token.auto_approve === true} />
                      ) : token.auto_approve ? (
                        <span className="text-xs text-amber-800">Trusted</span>
                      ) : (
                        <span className="text-xs text-zinc-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {!token.revoked_at && helpersSkipReady ? (
                        <HelpersSkipToggle id={token.id} enabled={token.helpers_skip_xos_approval === true} />
                      ) : token.helpers_skip_xos_approval ? (
                        <span className="text-xs text-amber-800">Skip XOS approval</span>
                      ) : (
                        <span className="text-xs text-zinc-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">{token.last_used_at ? new Date(token.last_used_at).toLocaleString() : "Never"}</td>
                    <td className="px-3 py-2">{statusLabel(token)}</td>
                    <td className="px-3 py-2">{token.revoked_at ? null : <RevokeButton id={token.id} />}</td>
                  </tr>
                ))}
                {serviceTokens.length === 0 ? (
                  <tr><td colSpan={7} className="px-3 py-4 text-zinc-500">No service tokens yet.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {approvalReady ? pending.map((item) => {
            const preview = item.preview as { receipt?: unknown; effect_snapshot?: unknown; effect_hash?: string } | null;
            return (
              <ApprovalCard
                key={item.id}
                id={item.id}
                tool={item.tool_name}
                receipt={JSON.stringify(preview?.effect_snapshot ?? preview?.receipt ?? item.preview, null, 2)}
              />
            );
          }) : (
            <div className="card p-5 text-sm">
              Approvals need migration 00220 in the migration history. Until then, sensitive previews cannot be run.
            </div>
          )}
          {recentActivity.length > 0 ? (
            <div className="card overflow-hidden">
              <div className="border-b border-zinc-200 px-4 py-3">
                <h2 className="card-title">Recent agent activity</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  Includes Trusted-agent auto-runs and helpers that skipped a receipt. Args are redacted. Pending receipts above still need Approve and run.
                </p>
              </div>
              <table className="w-full text-sm">
                <thead className="table-head text-left">
                  <tr>
                    <th className="px-3 py-2">When</th>
                    <th className="px-3 py-2">Agent</th>
                    <th className="px-3 py-2">Tool</th>
                    <th className="px-3 py-2">Result</th>
                    <th className="px-3 py-2">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {recentActivity.map((row) => (
                    <tr key={row.id} className="border-t border-zinc-200 align-top">
                      <td className="px-3 py-2 whitespace-nowrap text-xs">{new Date(row.created_at).toLocaleString()}</td>
                      <td className="px-3 py-2 text-xs">{row.token_name ?? "—"}</td>
                      <td className="px-3 py-2 font-mono text-xs">{row.tool_name}</td>
                      <td className="px-3 py-2 text-xs">{activityStatus(row)}</td>
                      <td className="px-3 py-2 text-xs text-zinc-600">{activityNote(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {rateLimitsReady ? (
            <form action={saveMcpRateLimits} className="space-y-3">
              <Section title="Agent rate limits">
                <Note>
                  Reads (list/search/summary) use a higher ceiling than writes. Changes are logged in Recent agent activity as settings.mcp_rate_limits.
                </Note>
                <Row label="Reads / minute" hint={`Per token. Default ${MCP_LIMIT_BOUNDS.read.default}. Range ${MCP_LIMIT_BOUNDS.read.min}–${MCP_LIMIT_BOUNDS.read.max}.`}>
                  <input
                    name="mcp_read_per_minute"
                    type="number"
                    min={MCP_LIMIT_BOUNDS.read.min}
                    max={MCP_LIMIT_BOUNDS.read.max}
                    defaultValue={rateLimits.perTokenRead}
                    className="input w-32"
                    required
                  />
                </Row>
                <Row label="Write calls / minute" hint={`Per token for mutating tools. Default ${MCP_LIMIT_BOUNDS.write.default}. Range ${MCP_LIMIT_BOUNDS.write.min}–${MCP_LIMIT_BOUNDS.write.max}.`}>
                  <input
                    name="mcp_write_per_minute"
                    type="number"
                    min={MCP_LIMIT_BOUNDS.write.min}
                    max={MCP_LIMIT_BOUNDS.write.max}
                    defaultValue={rateLimits.perToken}
                    className="input w-32"
                    required
                  />
                </Row>
                <Row label="Write executions / minute" hint={`Actual executes and confirm previews. Default ${MCP_LIMIT_BOUNDS.execute.default}. Range ${MCP_LIMIT_BOUNDS.execute.min}–${MCP_LIMIT_BOUNDS.execute.max}.`}>
                  <input
                    name="mcp_execute_per_minute"
                    type="number"
                    min={MCP_LIMIT_BOUNDS.execute.min}
                    max={MCP_LIMIT_BOUNDS.execute.max}
                    defaultValue={rateLimits.perExecute}
                    className="input w-32"
                    required
                  />
                </Row>
                <Row label="Auth failures / IP / minute" hint={`Default ${MCP_LIMIT_BOUNDS.authfail.default}. Range ${MCP_LIMIT_BOUNDS.authfail.min}–${MCP_LIMIT_BOUNDS.authfail.max}.`}>
                  <input
                    name="mcp_authfail_per_ip"
                    type="number"
                    min={MCP_LIMIT_BOUNDS.authfail.min}
                    max={MCP_LIMIT_BOUNDS.authfail.max}
                    defaultValue={rateLimits.authFailsPerIp}
                    className="input w-32"
                    required
                  />
                </Row>
              </Section>
              <SaveButton>Save rate limits</SaveButton>
            </form>
          ) : (
            <div className="card p-4 text-sm text-zinc-600">
              Agent rate limits need migration <code>00272_mcp_rate_limit_settings.sql</code> before they appear here. This page does not apply it. Until then the connector uses built-in defaults (600 reads / 120 writes / 20 executions per minute).
            </div>
          )}

          <MintForm />
          <RotateForm tokens={activeService.map((token) => ({ id: token.id, name: token.name, token_prefix: token.token_prefix }))} />
        </>
      )}
    </div>
  );
}

function statusLabel(token: TokenRow) {
  if (token.revoked_at) return "Revoked";
  if (token.expires_at && Date.parse(token.expires_at) <= Date.now()) return "Expired";
  if (token.overlap_until) return `Rotating until ${new Date(token.overlap_until).toLocaleString()}`;
  return "Active";
}

function activityStatus(row: AuditRow) {
  if (row.status === "ok" || row.status === "completed") return "Ran";
  if (row.status === "begun") return "Started";
  if (row.status === "confirmation_required") return "Waiting for you";
  if (row.status === "error" || row.status === "failed") return "Failed";
  return row.status;
}

function activityNote(row: AuditRow) {
  const args = row.args_redacted && typeof row.args_redacted === "object" && !Array.isArray(row.args_redacted)
    ? (row.args_redacted as Record<string, unknown>)
    : null;
  const bits: string[] = [];
  if (row.tool_name === "settings.mcp_rate_limits") bits.push("Rate limits updated");
  if (args?.auto_approve === true) bits.push("Trusted agent (auto-ran)");
  if (args?.helpers_skip_xos_approval === true) bits.push("Helpers skip");
  if (row.confirmation_id) bits.push(`Receipt ${row.confirmation_id.slice(0, 8)}…`);
  if (args?.receipt != null) bits.push("Effects logged");
  return bits.length ? bits.join(" · ") : "—";
}
