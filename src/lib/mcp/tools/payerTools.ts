/**
 * Phase 5 MCP tools for who-pays (purchase orders, line payer overrides, reads).
 * Wired into officeTools from office.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { applyPackageSelection, assignAddonEquipment } from "@/lib/packageSelection";
import { assignAddonSections } from "@/lib/planning";
import { balancesByPayer, clientBalance, venueBalance } from "@/lib/payer/balances";
import { loadPayerResolveContext } from "@/lib/payer/loadContext";
import {
  mcpPayerOverridePreview,
  purchaseOrderNeedsConfirm,
  resolvePurchaseOrderLines,
} from "@/lib/payer/mcpPayer";
import { effectivePayer, resolveLinePayer } from "@/lib/payer/resolve";
import type { Payer } from "@/lib/payer/types";
import type { LiveTool } from "../protocol";
import type { JsonSchema } from "../validate";

const UUID: JsonSchema = { type: "string", format: "uuid" };

function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", additionalProperties: false, properties, required };
}

function s(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  if (v == null) return null;
  const t = String(v).trim();
  return t === "" ? null : t;
}

function n(args: Record<string, unknown>, key: string): number {
  return Number(args[key] ?? 0) || 0;
}

function adminOf(ctx: { admin: SupabaseClient }): SupabaseClient {
  return ctx.admin;
}

async function logEvent(admin: SupabaseClient, eventId: string, action: string) {
  await admin.from("event_logs").insert({
    event_id: eventId,
    actor: "MCP",
    action,
  });
}

export const payerTools: LiveTool[] = [
  {
    name: "billing_partners_list",
    description: "List active billing partners and their payer rules.",
    scopes: ["money"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const admin = adminOf(ctx);
      const { data: partners, error } = await admin.from("billing_partners").select("*").order("name");
      if (error) throw new Error(error.message);
      const ids = (partners ?? []).map((p) => p.id as string);
      const { data: rules } = ids.length
        ? await admin.from("billing_payer_rules").select("*").in("billing_partner_id", ids).order("priority")
        : { data: [] };
      return { partners: partners ?? [], rules: rules ?? [] };
    },
  },
  {
    name: "venue_receivables_list",
    description: "Open venue balances by partner and event (age buckets).",
    scopes: ["money"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const admin = adminOf(ctx);
      const { data, error } = await admin.from("venue_receivables").select("*").limit(500);
      if (error) {
        if (/venue_receivables|does not exist/i.test(error.message)) {
          return { rows: [], note: "Apply migration 00261_payer_model.sql first." };
        }
        throw new Error(error.message);
      }
      return { rows: data ?? [] };
    },
  },
  {
    name: "events_set_line_payer",
    description:
      "Override who pays one charge line (package or event add-on). Requires payer_reason. Confirm when it disagrees with the rule.",
    scopes: ["money", "write.events"],
    confirm: true,
    inputSchema: obj(
      {
        event_id: UUID,
        line_kind: { type: "string", enum: ["package", "addon"] },
        event_addon_id: UUID,
        payer: { type: "string", enum: ["client", "venue"] },
        payer_reason: { type: "string", minLength: 1 },
      },
      ["event_id", "line_kind", "payer", "payer_reason"],
    ),
    async preview(args, ctx) {
      const { enabled, ctx: resolveCtx } = await loadPayerResolveContext(adminOf(ctx), s(args, "event_id")!);
      if (!enabled || !resolveCtx) {
        return { note: "Payer model is off — this tool is a no-op until the flag is enabled." };
      }
      const kind = s(args, "line_kind") as "package" | "addon";
      const itemId =
        kind === "addon" ? s(args, "event_addon_id") : resolveCtx.packageId;
      const preview = mcpPayerOverridePreview({
        ctx: resolveCtx,
        lineKind: kind,
        itemId,
        requestedPayer: s(args, "payer") as Payer,
        reason: s(args, "payer_reason"),
      });
      return preview;
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const { enabled, ctx: resolveCtx } = await loadPayerResolveContext(admin, eventId);
      if (!enabled || !resolveCtx) {
        return { ok: false, note: "Payer model disabled — no change." };
      }
      const payer = s(args, "payer") as Payer;
      const reason = s(args, "payer_reason");
      if (!reason) throw new Error("payer_reason is required.");
      const kind = s(args, "line_kind") as "package" | "addon";
      const now = new Date().toISOString();
      if (kind === "package") {
        const rule = resolveLinePayer(resolveCtx, "package", resolveCtx.packageId);
        const { error } = await admin
          .from("events")
          .update({
            package_payer: payer,
            package_billing_partner_id: payer === "venue" ? rule.billingPartnerId : null,
            package_payer_source: "override",
            package_overridden_by: "MCP",
            package_override_reason: reason,
            package_overridden_at: now,
          })
          .eq("id", eventId);
        if (error) throw new Error(error.message);
        await logEvent(admin, eventId, `Package payer overridden to ${payer}: ${reason}`);
        return { ok: true, line_kind: "package", payer, payer_source: "override" };
      }
      const addonRowId = s(args, "event_addon_id");
      if (!addonRowId) throw new Error("event_addon_id required for addon lines.");
      const { data: row } = await admin
        .from("event_addons")
        .select("id, addon_id")
        .eq("id", addonRowId)
        .eq("event_id", eventId)
        .maybeSingle();
      if (!row) throw new Error("Add-on line not found.");
      const rule = resolveLinePayer(resolveCtx, "addon", row.addon_id as string);
      const { error } = await admin
        .from("event_addons")
        .update({
          payer,
          billing_partner_id: payer === "venue" ? rule.billingPartnerId : null,
          payer_source: "override",
          overridden_by: "MCP",
          override_reason: reason,
          overridden_at: now,
        })
        .eq("id", addonRowId);
      if (error) throw new Error(error.message);
      await logEvent(admin, eventId, `Add-on ${row.addon_id} payer overridden to ${payer}: ${reason}`);
      return { ok: true, line_kind: "addon", event_addon_id: addonRowId, payer, payer_source: "override" };
    },
  },
  {
    name: "events_add_purchase_order",
    description:
      "Add a venue purchase order in one call: store the PO number, optional package, and add-on lines. Returns each line with its payer and rule. Confirm required (money).",
    scopes: ["money", "write.events"],
    confirm: true,
    inputSchema: obj(
      {
        event_id: UUID,
        po_number: { type: "string", minLength: 1 },
        package_id: UUID,
        billing_partner_id: UUID,
        issued_on: { type: "string" },
        lines: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              addon_id: UUID,
              quantity: { type: "integer", minimum: 1 },
              price_override: { type: "number", minimum: 0 },
              payer: { type: "string", enum: ["client", "venue"] },
              payer_reason: { type: "string" },
            },
            required: ["addon_id"],
          },
        },
      },
      ["event_id", "po_number"],
    ),
    async preview(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const { enabled, ctx: resolveCtx } = await loadPayerResolveContext(admin, eventId);
      if (!enabled || !resolveCtx) {
        return { note: "Payer model off — confirm still required but payer tags will be skipped." };
      }
      const linesIn = (Array.isArray(args.lines) ? args.lines : []) as Array<Record<string, unknown>>;
      const poLines = [
        ...(s(args, "package_id") || resolveCtx.packageId
          ? [
              {
                kind: "package" as const,
                itemId: (s(args, "package_id") || resolveCtx.packageId)!,
                name: "package",
                quantity: 1,
                price: 0,
              },
            ]
          : []),
        ...linesIn.map((l) => ({
          kind: "addon" as const,
          itemId: String(l.addon_id),
          name: String(l.addon_id),
          quantity: Math.max(1, Math.round(Number(l.quantity) || 1)),
          price: Number(l.price_override ?? 0),
          requestedPayer: (l.payer as Payer | undefined) ?? null,
          reason: (l.payer_reason as string | undefined) ?? null,
        })),
      ];
      return {
        po_number: s(args, "po_number"),
        needs_confirm_for_overrides: purchaseOrderNeedsConfirm(poLines, resolveCtx),
        lines: resolvePurchaseOrderLines(resolveCtx, poLines),
      };
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const poNumber = s(args, "po_number")!;
      const { enabled, ctx: resolveCtx } = await loadPayerResolveContext(admin, eventId);
      const partnerId =
        s(args, "billing_partner_id") ||
        resolveCtx?.partners.find((p) => p.venue_id === resolveCtx.venueId)?.id ||
        null;

      const { data: order, error: orderErr } = await admin
        .from("billing_orders")
        .insert({
          event_id: eventId,
          billing_partner_id: partnerId,
          payer: "venue",
          po_number: poNumber,
          issued_on: s(args, "issued_on") ?? new Date().toISOString().slice(0, 10),
          source: "mcp",
          created_by: "MCP",
        })
        .select("id, po_number")
        .single();
      if (orderErr) throw new Error(orderErr.message);

      const packageId = s(args, "package_id");
      if (packageId) {
        try {
          const { data: ev } = await admin.from("events").select("event_date").eq("id", eventId).maybeSingle();
          await applyPackageSelection(admin, eventId, packageId, (ev?.event_date as string | null) ?? null, false);
        } catch {
          await admin.from("events").update({ package_id: packageId }).eq("id", eventId);
        }
        if (enabled) {
          const rule = resolveCtx
            ? resolveLinePayer({ ...resolveCtx, packageId }, "package", packageId)
            : null;
          await admin
            .from("events")
            .update({
              package_billing_order_id: order.id,
              package_payer: rule?.payer ?? "venue",
              package_billing_partner_id: rule?.billingPartnerId ?? partnerId,
              package_payer_source: "rule",
              package_payer_rule_id: rule?.ruleId ?? null,
            })
            .eq("id", eventId);
        }
      }

      const linesIn = (Array.isArray(args.lines) ? args.lines : []) as Array<Record<string, unknown>>;
      const lineResults = [];
      for (const l of linesIn) {
        const addonId = String(l.addon_id);
        const quantity = Math.max(1, Math.round(Number(l.quantity) || 1));
        const priceOverride = typeof l.price_override === "number" ? l.price_override : null;
        const requested = (l.payer as Payer | undefined) ?? null;
        const reason = (l.payer_reason as string | undefined) ?? null;
        const rule = resolveCtx ? resolveLinePayer(resolveCtx, "addon", addonId) : null;
        const conflicts = requested && rule && rule.payer !== requested;
        if (conflicts && !reason) {
          throw new Error(`payer_reason required to override add-on ${addonId} (rule says ${rule.payer}).`);
        }
        const payer = requested ?? rule?.payer ?? "client";
        const payerSource = conflicts ? "override" : "rule";
        const insert: Record<string, unknown> = {
          event_id: eventId,
          addon_id: addonId,
          quantity,
          price_override: priceOverride,
        };
        if (enabled) {
          insert.payer = payer;
          insert.billing_partner_id = payer === "venue" ? rule?.billingPartnerId ?? partnerId : null;
          insert.payer_source = payerSource;
          insert.payer_rule_id = rule?.ruleId ?? null;
          insert.billing_order_id = order.id;
          if (payerSource === "override") {
            insert.overridden_by = "MCP";
            insert.override_reason = reason;
            insert.overridden_at = new Date().toISOString();
          }
        }
        const { data: inserted, error } = await admin.from("event_addons").insert(insert).select("id").single();
        if (error) throw new Error(error.message);
        await assignAddonEquipment(admin, eventId, addonId);
        await assignAddonSections(eventId, addonId);
        if (payerSource === "override") {
          await logEvent(
            admin,
            eventId,
            `Add-on ${addonId} x${quantity} added by MCP (PO ${poNumber}). Payer ${payer} override (rule ${rule?.payer}): ${reason}`,
          );
        } else {
          await logEvent(
            admin,
            eventId,
            `Add-on ${addonId} x${quantity} added by MCP (PO ${poNumber}). Payer ${payer}, rule ${rule?.ruleNotes ?? "default"}.`,
          );
        }
        lineResults.push({
          event_addon_id: inserted?.id,
          addon_id: addonId,
          quantity,
          price: priceOverride,
          payer,
          payer_source: payerSource,
          rule: rule?.ruleNotes ?? null,
          billing_partner_id: payer === "venue" ? rule?.billingPartnerId ?? partnerId : null,
        });
      }

      let balances = { client: 0, venue: 0 };
      if (enabled && resolveCtx) {
        const { data: bal } = await admin.rpc("event_balances_by_payer", { p_event_id: eventId });
        const rows = (bal ?? []) as Array<{ payer: string; balance: number }>;
        balances = {
          client: rows.filter((r) => r.payer === "client").reduce((s, r) => s + Number(r.balance), 0),
          venue: rows.filter((r) => r.payer === "venue").reduce((s, r) => s + Number(r.balance), 0),
        };
      }

      return {
        ok: true,
        billing_order_id: order.id,
        po_number: order.po_number,
        lines: lineResults,
        balances_by_payer: balances,
      };
    },
  },
];

/** Apply optional payer override when adding an add-on via MCP. */
export async function applyAddonPayerOnInsert(
  admin: SupabaseClient,
  input: {
    eventId: string;
    addonId: string;
    eventAddonId: string;
    requestedPayer: Payer | null;
    reason: string | null;
  },
): Promise<{
  payer: Payer;
  payer_source: string;
  rule: string | null;
  billing_partner_id: string | null;
  needs_confirm_message?: string;
}> {
  const { enabled, ctx } = await loadPayerResolveContext(admin, input.eventId);
  if (!enabled || !ctx) {
    return { payer: "client", payer_source: "legacy", rule: null, billing_partner_id: null };
  }
  const rule = resolveLinePayer(ctx, "addon", input.addonId);
  if (input.requestedPayer && input.requestedPayer !== rule.payer) {
    if (!input.reason) {
      throw new Error(
        `Rule says ${rule.payer}${rule.ruleNotes ? ` (${rule.ruleNotes})` : ""}, you asked for ${input.requestedPayer}. Provide payer_reason and confirm.`,
      );
    }
    await admin
      .from("event_addons")
      .update({
        payer: input.requestedPayer,
        billing_partner_id: input.requestedPayer === "venue" ? rule.billingPartnerId : null,
        payer_source: "override",
        overridden_by: "MCP",
        override_reason: input.reason,
        overridden_at: new Date().toISOString(),
        payer_rule_id: rule.ruleId,
      })
      .eq("id", input.eventAddonId);
    await logEvent(
      admin,
      input.eventId,
      `Add-on ${input.addonId} payer overridden to ${input.requestedPayer} (rule ${rule.payer}): ${input.reason}`,
    );
    return {
      payer: input.requestedPayer,
      payer_source: "override",
      rule: rule.ruleNotes,
      billing_partner_id: input.requestedPayer === "venue" ? rule.billingPartnerId : null,
    };
  }
  const payer = input.requestedPayer ?? rule.payer;
  await admin
    .from("event_addons")
    .update({
      payer,
      billing_partner_id: payer === "venue" ? rule.billingPartnerId : null,
      payer_source: "rule",
      payer_rule_id: rule.ruleId,
    })
    .eq("id", input.eventAddonId);
  return {
    payer,
    payer_source: "rule",
    rule: rule.ruleNotes,
    billing_partner_id: payer === "venue" ? rule.billingPartnerId : null,
  };
}

// silence unused import warnings when tree-shaken oddly
void effectivePayer;
void balancesByPayer;
void clientBalance;
void venueBalance;
