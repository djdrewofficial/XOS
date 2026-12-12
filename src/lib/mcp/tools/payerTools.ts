/**
 * Phase 5 MCP tools for who-pays (purchase orders, line payer overrides, reads).
 * Wired into officeTools from office.ts. Every write here is confirm:true, so a
 * human approves the preview (which lists each line's payer and any override)
 * before anything changes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { applyPackageSelection, assignAddonEquipment } from "@/lib/packageSelection";
import { assignAddonSections } from "@/lib/planning";
import { loadEventPayerMoney } from "@/lib/payer/eventMoneyServer";
import { loadPayerModelFlag, loadPayerResolveContext } from "@/lib/payer/loadContext";
import { overrideLogAction, resolvePurchaseOrderLines } from "@/lib/payer/mcpPayer";
import { effectivePayer, partnerForVenue, resolveLinePayer } from "@/lib/payer/resolve";
import type { Payer, ResolveContext, ResolveResult } from "@/lib/payer/types";
import type { ToolContext } from "../types";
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

function actor(ctx: ToolContext) {
  return `mcp:${ctx.token.name}`.slice(0, 80);
}

async function logEvent(admin: SupabaseClient, eventId: string, who: string, action: string) {
  const { error } = await admin.from("event_logs").insert({ event_id: eventId, actor: who, action: action.slice(0, 500) });
  if (error) throw new Error(error.message);
}

const OFF_NOTE = "Who pays is off (Settings → Billing partners). Turn it on before using this tool.";

/** Partner a venue-paid line should carry: the rule's, else the event venue's. */
function venuePartnerFor(ctx: ResolveContext, rule: ResolveResult): string {
  const id = rule.billingPartnerId ?? partnerForVenue(ctx.partners, ctx.venueId)?.id ?? null;
  if (!id) throw new Error("This event's venue has no active billing partner, so a line can't be billed to the venue.");
  return id;
}

type PoLineArg = { addon_id: string; quantity?: number; price_override?: number; payer?: Payer; payer_reason?: string };

function poLinesOf(args: Record<string, unknown>): PoLineArg[] {
  return (Array.isArray(args.lines) ? args.lines : []) as PoLineArg[];
}

async function loadPoContext(admin: SupabaseClient, args: Record<string, unknown>) {
  const eventId = s(args, "event_id")!;
  const packageId = s(args, "package_id");
  const lines = poLinesOf(args);
  if (lines.length > 50) throw new Error("A purchase order can carry at most 50 add-on lines per call.");
  const { enabled, ctx } = await loadPayerResolveContext(admin, eventId, {
    extraAddonIds: lines.map((l) => l.addon_id),
    extraPackageIds: packageId ? [packageId] : [],
  });
  if (!enabled) throw new Error(OFF_NOTE);
  if (!ctx) throw new Error("Event not found.");

  const eventPartner = partnerForVenue(ctx.partners, ctx.venueId);
  const partnerArg = s(args, "billing_partner_id");
  if (partnerArg && partnerArg !== eventPartner?.id) {
    throw new Error("billing_partner_id must be the active billing partner for this event's venue.");
  }
  if (!eventPartner) throw new Error("This event's venue has no active billing partner, so it can't take a purchase order.");

  const planned = resolvePurchaseOrderLines(
    ctx,
    lines.map((l) => ({
      kind: "addon" as const,
      itemId: l.addon_id,
      name: l.addon_id,
      quantity: Math.max(1, Math.round(Number(l.quantity) || 1)),
      price: Number(l.price_override ?? 0),
      requestedPayer: l.payer ?? null,
      reason: l.payer_reason ?? null,
    })),
  );
  for (const p of planned) {
    if (p.needsConfirm && !(p.reason ?? "").trim()) {
      throw new Error(`payer_reason is required to bill add-on ${p.itemId} to the ${p.payer} (the rule says ${p.payer === "venue" ? "client" : "venue"}).`);
    }
  }
  const packageRule = packageId ? resolveLinePayer(ctx, "package", packageId) : null;
  return { eventId, packageId, lines, ctx, eventPartner, planned, packageRule };
}

async function existingOrder(admin: SupabaseClient, eventId: string, poNumber: string) {
  const { data, error } = await admin
    .from("billing_orders")
    .select("id, po_number, billing_partner_id, status")
    .eq("event_id", eventId)
    .eq("po_number", poNumber)
    .neq("status", "void")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { id: string; po_number: string; billing_partner_id: string | null; status: string } | null;
}

async function orderResult(admin: SupabaseClient, eventId: string, order: { id: string; po_number: string }, replayed: boolean) {
  const [{ data: lines, error }, money] = await Promise.all([
    admin
      .from("event_addons")
      .select("id, addon_id, quantity, price_override, payer, payer_source, billing_partner_id")
      .eq("billing_order_id", order.id)
      .order("id"),
    loadEventPayerMoney(admin, eventId),
  ]);
  if (error) throw new Error(error.message);
  return {
    ok: true,
    replayed,
    billing_order_id: order.id,
    po_number: order.po_number,
    lines: (lines ?? []).map((l) => ({
      event_addon_id: l.id,
      addon_id: l.addon_id,
      quantity: l.quantity,
      price_override: l.price_override,
      payer: l.payer,
      payer_source: l.payer_source,
      billing_partner_id: l.billing_partner_id,
    })),
    balances_by_payer: money
      ? { client: money.split.clientBalance, venue: money.split.venueBalance }
      : null,
  };
}

export const payerTools: LiveTool[] = [
  {
    name: "billing_partners_list",
    description: "List billing partners and their payer rules.",
    scopes: ["money"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const admin = ctx.admin;
      if (!(await loadPayerModelFlag(admin))) return { partners: [], rules: [], note: OFF_NOTE };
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
      const admin = ctx.admin;
      if (!(await loadPayerModelFlag(admin))) return { rows: [], note: OFF_NOTE };
      const { data, error } = await admin.from("venue_receivables").select("*").order("event_date").limit(500);
      if (error) throw new Error(error.message);
      return { rows: data ?? [] };
    },
  },
  {
    name: "events_set_line_payer",
    description:
      "Set who pays one charge line (package, fees, or an event add-on). payer_reason is required; the preview shows the rule's answer and whether this is an override.",
    scopes: ["money", "write.events"],
    confirm: true,
    inputSchema: obj(
      {
        event_id: UUID,
        line_kind: { type: "string", enum: ["package", "fees", "addon"] },
        event_addon_id: UUID,
        payer: { type: "string", enum: ["client", "venue"] },
        payer_reason: { type: "string", minLength: 1, maxLength: 500 },
      },
      ["event_id", "line_kind", "payer", "payer_reason"],
    ),
    async preview(args, ctx) {
      const plan = await planLinePayer(ctx.admin, args);
      return {
        event_id: plan.eventId,
        line: plan.label,
        current_payer: plan.current,
        rule_payer: plan.rule.payer,
        rule: plan.rule.ruleNotes,
        new_payer: plan.payer,
        override: plan.payer !== plan.rule.payer,
        reason: s(args, "payer_reason"),
      };
    },
    async execute(args, ctx) {
      const admin = ctx.admin;
      const plan = await planLinePayer(admin, args);
      const reason = s(args, "payer_reason")!;
      const isOverride = plan.payer !== plan.rule.payer;
      const partner = plan.payer === "venue" ? venuePartnerFor(plan.ctx, plan.rule) : null;
      const who = actor(ctx);
      const source = isOverride ? "override" : "rule";
      const audit = (prefix: string) =>
        isOverride
          ? { [`${prefix}overridden_by`]: who, [`${prefix}override_reason`]: reason }
          : { [`${prefix}overridden_by`]: null, [`${prefix}override_reason`]: null, [`${prefix}overridden_at`]: null };

      let error: { message: string } | null = null;
      if (plan.kind === "addon") {
        ({ error } = await admin
          .from("event_addons")
          .update({ payer: plan.payer, billing_partner_id: partner, payer_source: source, payer_rule_id: plan.rule.ruleId, ...audit("") })
          .eq("id", plan.eventAddonId!));
      } else {
        const p = plan.kind === "package" ? "package_" : "fees_";
        ({ error } = await admin
          .from("events")
          .update({
            [`${p}payer`]: plan.payer,
            [`${p}billing_partner_id`]: partner,
            [`${p}payer_source`]: source,
            [`${p}payer_rule_id`]: plan.rule.ruleId,
            ...audit(p),
          })
          .eq("id", plan.eventId));
      }
      if (error) throw new Error(error.message);
      await logEvent(admin, plan.eventId, who, overrideLogAction({ lineLabel: plan.label, from: plan.current, to: plan.payer, reason }));
      return { ok: true, line_kind: plan.kind, event_addon_id: plan.eventAddonId, payer: plan.payer, payer_source: source };
    },
  },
  {
    name: "events_add_purchase_order",
    description:
      "Add a venue purchase order in one call: the PO number, an optional package, and add-on lines, each tagged with who pays. Safe to retry: the same PO number on the same event returns the existing order and adds nothing. Lines that go against the payer rule need payer_reason; the preview lists every line's payer.",
    scopes: ["money", "write.events"],
    confirm: true,
    inputSchema: obj(
      {
        event_id: UUID,
        po_number: { type: "string", minLength: 1, maxLength: 80 },
        package_id: UUID,
        billing_partner_id: UUID,
        issued_on: { type: "string", format: "date" },
        lines: {
          type: "array",
          items: obj(
            {
              addon_id: UUID,
              quantity: { type: "integer", minimum: 1 },
              price_override: { type: "number", minimum: 0 },
              payer: { type: "string", enum: ["client", "venue"] },
              payer_reason: { type: "string", maxLength: 500 },
            },
            ["addon_id"],
          ),
        },
      },
      ["event_id", "po_number"],
    ),
    async preview(args, ctx) {
      const admin = ctx.admin;
      const poNumber = s(args, "po_number")!;
      const plan = await loadPoContext(admin, args);
      const existing = await existingOrder(admin, plan.eventId, poNumber);
      if (existing) {
        return { po_number: poNumber, note: "This PO number already exists on the event. Confirming returns it unchanged and adds nothing." };
      }
      return {
        po_number: poNumber,
        billing_partner: plan.eventPartner.name,
        package: plan.packageId
          ? { package_id: plan.packageId, payer: plan.packageRule?.payer ?? "client", rule: plan.packageRule?.ruleNotes ?? null }
          : null,
        lines: plan.planned.map((p) => ({
          addon_id: p.itemId,
          quantity: p.quantity,
          price_override: p.price || null,
          payer: p.payer,
          override: p.needsConfirm,
          rule: p.rule,
          reason: p.reason ?? null,
        })),
      };
    },
    async execute(args, ctx) {
      const admin = ctx.admin;
      const poNumber = s(args, "po_number")!;
      const who = actor(ctx);
      const plan = await loadPoContext(admin, args);
      const { eventId } = plan;

      const existing = await existingOrder(admin, eventId, poNumber);
      if (existing) return orderResult(admin, eventId, existing, true);

      if (plan.packageId && plan.packageId !== plan.ctx.packageId) {
        const { data: ev } = await admin.from("events").select("event_date").eq("id", eventId).maybeSingle();
        await applyPackageSelection(admin, eventId, plan.packageId, (ev?.event_date as string | null) ?? null, false);
      }

      const { data: order, error: orderErr } = await admin
        .from("billing_orders")
        .insert({
          event_id: eventId,
          billing_partner_id: plan.eventPartner.id,
          payer: "venue",
          po_number: poNumber,
          issued_on: s(args, "issued_on") ?? new Date().toISOString().slice(0, 10),
          source: "mcp",
          created_by: who,
        })
        .select("id, po_number")
        .single();
      if (orderErr) {
        // Lost a race with a concurrent retry: the unique index kept one order.
        if (orderErr.code === "23505") {
          const raced = await existingOrder(admin, eventId, poNumber);
          if (raced) return orderResult(admin, eventId, raced, true);
        }
        throw new Error(orderErr.message);
      }

      if (plan.packageId) {
        const { error } = await admin.from("events").update({ package_billing_order_id: order.id }).eq("id", eventId);
        if (error) throw new Error(error.message);
      }

      const rows = plan.planned.map((p, i) => {
        const rule = resolveLinePayer(plan.ctx, "addon", p.itemId);
        const isOverride = p.needsConfirm;
        return {
          event_id: eventId,
          addon_id: p.itemId,
          quantity: p.quantity,
          price_override: typeof plan.lines[i].price_override === "number" ? plan.lines[i].price_override : null,
          billing_order_id: order.id,
          payer: p.payer,
          billing_partner_id: p.payer === "venue" ? venuePartnerFor(plan.ctx, rule) : null,
          payer_source: isOverride ? "override" : "rule",
          payer_rule_id: rule.ruleId,
          overridden_by: isOverride ? who : null,
          override_reason: isOverride ? (p.reason ?? null) : null,
        };
      });
      if (rows.length) {
        const { error } = await admin.from("event_addons").insert(rows);
        if (error) {
          await admin.from("billing_orders").delete().eq("id", order.id);
          throw new Error(error.message);
        }
        for (const r of rows) {
          await assignAddonEquipment(admin, eventId, r.addon_id);
          await assignAddonSections(eventId, r.addon_id);
        }
      }

      const overrides = plan.planned.filter((p) => p.needsConfirm);
      await logEvent(
        admin,
        eventId,
        who,
        `PO ${poNumber} added: ${rows.length} add-on line(s)${plan.packageId ? " + package" : ""}${
          overrides.length ? `; ${overrides.length} payer override(s)` : ""
        }.`,
      );
      for (const p of overrides) {
        await logEvent(
          admin,
          eventId,
          who,
          overrideLogAction({ lineLabel: `add-on ${p.itemId} (PO ${poNumber})`, from: p.payer === "venue" ? "client" : "venue", to: p.payer, reason: p.reason ?? "" }),
        );
      }
      return orderResult(admin, eventId, order, false);
    },
  },
];

async function planLinePayer(admin: SupabaseClient, args: Record<string, unknown>) {
  const eventId = s(args, "event_id")!;
  const kind = s(args, "line_kind") as "package" | "fees" | "addon";
  const payer = s(args, "payer") as Payer;
  if (!s(args, "payer_reason")) throw new Error("payer_reason is required.");

  let eventAddonId: string | null = null;
  type AddonLine = { id: string; addon_id: string; payer: Payer | null; payer_source: string | null };
  let addon: AddonLine | null = null;
  if (kind === "addon") {
    eventAddonId = s(args, "event_addon_id");
    if (!eventAddonId) throw new Error("event_addon_id is required for add-on lines.");
    const { data, error } = await admin
      .from("event_addons")
      .select("id, addon_id, payer, payer_source")
      .eq("id", eventAddonId)
      .eq("event_id", eventId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Add-on line not found on this event.");
    addon = data as AddonLine;
  }

  const { enabled, ctx } = await loadPayerResolveContext(admin, eventId, { extraAddonIds: addon ? [addon.addon_id] : [] });
  if (!enabled) throw new Error(OFF_NOTE);
  if (!ctx) throw new Error("Event not found.");
  if (kind === "package" && !ctx.packageId) throw new Error("This event has no package.");

  const itemId = kind === "addon" ? addon!.addon_id : kind === "package" ? ctx.packageId : null;
  const rule = resolveLinePayer(ctx, kind, itemId);

  let stored: { payer: Payer | null; source: string | null };
  if (addon) {
    stored = { payer: addon.payer, source: addon.payer_source };
  } else {
    const { data, error } = await admin
      .from("events")
      .select("package_payer, package_payer_source, fees_payer, fees_payer_source")
      .eq("id", eventId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = (data ?? {}) as Record<string, string | null>;
    stored =
      kind === "package"
        ? { payer: row.package_payer as Payer | null, source: row.package_payer_source }
        : { payer: row.fees_payer as Payer | null, source: row.fees_payer_source };
  }
  const current = effectivePayer({
    storedPayer: stored.payer,
    payerSource: stored.source as ResolveResult["source"] | null,
    ctx,
    lineKind: kind,
    itemId,
  }).payer;
  const label = kind === "addon" ? `add-on ${addon!.addon_id}` : kind;
  return { eventId, kind, payer, eventAddonId, ctx, rule, current, label };
}
