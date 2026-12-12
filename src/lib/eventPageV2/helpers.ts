/**
 * Phase 1 Actions menu: light grouping of booking helpers.
 * Phase 3 replaces this with full status/send groups + confirm dialogs.
 */

import type { HelperAction } from "@/lib/helperSummary";

export type HelperGroupId = "change_status" | "change_status_and_send" | "send" | "other";

export type GroupedHelper = {
  id: string;
  title: string;
  button_text: string;
  group: HelperGroupId;
};

const GROUP_LABELS: Record<HelperGroupId, string> = {
  change_status: "Change status",
  change_status_and_send: "Change status and send",
  send: "Send",
  other: "Other",
};

export function helperGroupLabel(group: HelperGroupId): string {
  return GROUP_LABELS[group];
}

/** Derive a Phase-1 menu group from the helper's action types. */
export function groupForHelperActions(actions: HelperAction[] | null | undefined): HelperGroupId {
  const list = actions ?? [];
  const hasStatus = list.some((a) => a.type === "set_status");
  const hasSend = list.some(
    (a) =>
      a.type === "send_email" ||
      a.type === "send_sms" ||
      a.type === "send_email_staff" ||
      a.type === "send_sms_staff",
  );
  if (hasStatus && hasSend) return "change_status_and_send";
  if (hasStatus) return "change_status";
  if (hasSend) return "send";
  return "other";
}

export function groupHelpers<T extends { id: string; title: string; button_text: string; actions?: HelperAction[] | null }>(
  helpers: T[],
): Array<{ group: HelperGroupId; label: string; helpers: T[] }> {
  const buckets: Record<HelperGroupId, T[]> = {
    change_status: [],
    change_status_and_send: [],
    send: [],
    other: [],
  };
  for (const h of helpers) {
    buckets[groupForHelperActions(h.actions)].push(h);
  }
  const order: HelperGroupId[] = ["change_status", "change_status_and_send", "send", "other"];
  return order
    .filter((g) => buckets[g].length > 0)
    .map((g) => ({ group: g, label: helperGroupLabel(g), helpers: buckets[g] }));
}
