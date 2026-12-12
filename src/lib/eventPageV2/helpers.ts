/**
 * Phase 3 Actions menu: group booking helpers by what they do (status / send),
 * grey non-applicable items with a reason, and label channels / status dots.
 */

import type { HelperAction } from "@/lib/helperSummary";

export type HelperGroupId =
  | "change_status"
  | "change_status_and_send"
  | "send_to_client"
  | "send_to_crew";

export type StatusGroupKind = "leads" | "pending" | "booked" | "lost";

export type HelperVisibilityContext = {
  statusId: string | null;
  /** Status name for the current event (used in grey reasons). */
  statusName?: string | null;
  ranHelperIds: string[];
  hasPayments: boolean;
  /** Venue-paid / financials hidden — greys payment-receipt helpers. */
  financialsHidden?: boolean;
  statusNamesById?: Record<string, string>;
};

export type MenuHelper = {
  id: string;
  title: string;
  button_text: string;
  actions?: HelperAction[] | null;
  visible_status_ids?: string[];
  hide_if_payment_made?: boolean;
  hide_if_already_ran?: boolean;
  hide_if_helpers_ran?: string[];
};

const GROUP_LABELS: Record<HelperGroupId, string> = {
  change_status: "Change status",
  change_status_and_send: "Change status and send",
  send_to_client: "Send to client",
  send_to_crew: "Send to crew",
};

const GROUP_HINTS: Record<HelperGroupId, string> = {
  change_status: "Nothing is sent",
  change_status_and_send: "Asks you to confirm",
  send_to_client: "Asks you to confirm",
  send_to_crew: "Asks you to confirm",
};

const SEND_TYPES = new Set([
  "send_email",
  "send_sms",
  "send_email_staff",
  "send_sms_staff",
  "send_app_demo",
  "send_app_notification",
]);

const CLIENT_SEND_TYPES = new Set(["send_email", "send_sms", "send_app_demo", "send_app_notification"]);
const CREW_SEND_TYPES = new Set(["send_email_staff", "send_sms_staff"]);

export function helperGroupLabel(group: HelperGroupId): string {
  return GROUP_LABELS[group];
}

export function helperGroupHint(group: HelperGroupId): string {
  return GROUP_HINTS[group];
}

export function actionIsSend(type: string | undefined | null): boolean {
  return !!type && SEND_TYPES.has(type);
}

export function actionIsClientSend(type: string | undefined | null): boolean {
  return !!type && CLIENT_SEND_TYPES.has(type);
}

export function actionIsCrewSend(type: string | undefined | null): boolean {
  return !!type && CREW_SEND_TYPES.has(type);
}

export function helperHasSend(actions: HelperAction[] | null | undefined): boolean {
  return (actions ?? []).some((a) => actionIsSend(a.type));
}

export function helperHasStatus(actions: HelperAction[] | null | undefined): boolean {
  return (actions ?? []).some((a) => a.type === "set_status");
}

/** True when the helper only changes status (no email/SMS/app send). Other
 *  side effects (note, journey, dates) may still run — those block Undo. */
export function isStatusOnlyHelper(actions: HelperAction[] | null | undefined): boolean {
  const list = actions ?? [];
  if (!helperHasStatus(list)) return false;
  return !helperHasSend(list);
}

/** Undo is only safe when the helper does nothing but set_status. */
export function isPureStatusChange(actions: HelperAction[] | null | undefined): boolean {
  const list = (actions ?? []).filter((a) => a.type);
  return list.length > 0 && list.every((a) => a.type === "set_status");
}

/** Derive a Phase-3 menu group from the helper's action types. */
export function groupForHelperActions(actions: HelperAction[] | null | undefined): HelperGroupId {
  const list = actions ?? [];
  const hasStatus = helperHasStatus(list);
  const hasSend = helperHasSend(list);
  const hasCrewSend = list.some((a) => actionIsCrewSend(a.type));
  const hasClientSend = list.some((a) => actionIsClientSend(a.type) || (a.type === "send_email" && a.to === "custom"));

  if (hasStatus && hasSend) return "change_status_and_send";
  if (hasStatus) return "change_status";
  if (hasCrewSend && !hasClientSend) return "send_to_crew";
  if (hasSend) return "send_to_client";
  // Non-send / non-status helpers (rare) sit with client sends so they stay reachable.
  return "send_to_client";
}

export function groupHelpers<T extends { id: string; title: string; button_text: string; actions?: HelperAction[] | null }>(
  helpers: T[],
): Array<{ group: HelperGroupId; label: string; hint: string; helpers: T[] }> {
  const buckets: Record<HelperGroupId, T[]> = {
    change_status: [],
    change_status_and_send: [],
    send_to_client: [],
    send_to_crew: [],
  };
  for (const h of helpers) {
    buckets[groupForHelperActions(h.actions)].push(h);
  }
  const order: HelperGroupId[] = [
    "change_status",
    "change_status_and_send",
    "send_to_client",
    "send_to_crew",
  ];
  return order
    .filter((g) => buckets[g].length > 0)
    .map((g) => ({
      group: g,
      label: helperGroupLabel(g),
      hint: helperGroupHint(g),
      helpers: buckets[g],
    }));
}

export function statusGroupKind(status: {
  is_booked_group?: boolean | null;
  is_leads_group?: boolean | null;
  is_lost_sale_group?: boolean | null;
} | null | undefined): StatusGroupKind {
  if (!status) return "pending";
  if (status.is_lost_sale_group) return "lost";
  if (status.is_booked_group) return "booked";
  if (status.is_leads_group) return "leads";
  return "pending";
}

/** Colored status-group dots for the Change status menu (mockup 05). */
export function statusGroupDotClass(kind: StatusGroupKind): string {
  switch (kind) {
    case "booked":
      return "bg-emerald-500";
    case "lost":
      return "bg-red-500";
    case "leads":
      return "bg-zinc-400";
    default:
      return "bg-amber-400";
  }
}

export function targetStatusId(actions: HelperAction[] | null | undefined): string | null {
  const hit = (actions ?? []).find((a) => a.type === "set_status" && a.status_id);
  return hit?.status_id ?? null;
}

/** Channel chips shown on the right of send menu rows ("Email", "Email + text"). */
export function channelsHint(actions: HelperAction[] | null | undefined): string | null {
  const list = actions ?? [];
  const email = list.some(
    (a) => a.type === "send_email" || a.type === "send_email_staff" || a.type === "send_app_demo",
  );
  const text = list.some(
    (a) => a.type === "send_sms" || a.type === "send_sms_staff" || a.type === "send_app_demo",
  );
  if (email && text) return "Email + text";
  if (email) return "Email";
  if (text) return "Text";
  return null;
}

/**
 * Why a helper is not clickable right now. Returns null when it is available.
 * Same rules as today's hide filters — shown greyed instead of removed.
 */
export function helperDisabledReason(
  helper: MenuHelper,
  ctx: HelperVisibilityContext,
): string | null {
  const visible = helper.visible_status_ids ?? [];
  if (visible.length > 0 && (!ctx.statusId || !visible.includes(ctx.statusId))) {
    const names = visible
      .map((id) => ctx.statusNamesById?.[id])
      .filter(Boolean) as string[];
    if (names.length === 1) return names[0];
    if (names.length > 1) return `Only for ${names.slice(0, 2).join(" / ")}`;
    return ctx.statusName ? `Not for ${ctx.statusName}` : "Wrong status";
  }
  if (helper.hide_if_payment_made && ctx.hasPayments) {
    return "Payment already made";
  }
  if (helper.hide_if_already_ran && ctx.ranHelperIds.includes(helper.id)) {
    return "Already ran";
  }
  const blockers = helper.hide_if_helpers_ran ?? [];
  if (blockers.some((id) => ctx.ranHelperIds.includes(id))) {
    return "Already ran";
  }
  if (
    ctx.financialsHidden &&
    /payment\s*receipt/i.test(`${helper.title} ${helper.button_text}`)
  ) {
    return "Off for venue-paid events";
  }
  const target = targetStatusId(helper.actions);
  if (target && ctx.statusId && target === ctx.statusId && isStatusOnlyHelper(helper.actions)) {
    return "Current status";
  }
  return null;
}

/** Helpers for the menu: include greyed ones; exclude only when the reason is unknown. */
export function helpersForActionsMenu<T extends MenuHelper>(
  helpers: T[],
  ctx: HelperVisibilityContext,
): Array<T & { disabledReason: string | null }> {
  return helpers.map((h) => ({ ...h, disabledReason: helperDisabledReason(h, ctx) }));
}
