"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  previewAppNotification,
  previewManualAppNotification,
  queueAppNotificationTemplate,
  queueAppNotificationTestToUser,
  queueManualAppNotification,
  type ManualNotifPayload,
} from "@/lib/appNotifications";
import { APP_NOTIF_TABS, type AppNotifAudience, type AppNotifTapAction, type ManualAudienceSpec } from "@/lib/appNotificationsLogic";

/** Admin/master_admin with settings edit — same gate as the rest of App Notifications. */
async function requireAppNotifAdmin() {
  await requireModule("settings", "edit", { mode: "throw" });
  const me = await getMe();
  if (!me || me.accountType !== "staff") throw new Error("Not authorized.");
  return me;
}

function parseAudience(raw: unknown): ManualAudienceSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode = String(o.mode ?? "test_to_me") as ManualAudienceSpec["mode"];
  const membership = (String(o.membership ?? "hosts_and_guests") as AppNotifAudience) || "hosts_and_guests";
  const asUuidList = (v: unknown) =>
    Array.isArray(v) ? v.map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)) : [];
  return {
    mode,
    eventIds: asUuidList(o.eventIds),
    authUserIds: asUuidList(o.authUserIds),
    membership,
    includeCancelledArchived: o.includeCancelledArchived === true,
    eventDateFrom: typeof o.eventDateFrom === "string" && o.eventDateFrom ? o.eventDateFrom : null,
    eventDateTo: typeof o.eventDateTo === "string" && o.eventDateTo ? o.eventDateTo : null,
    statusIds: asUuidList(o.statusIds),
  };
}

function parsePayload(raw: unknown): ManualNotifPayload {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const tap = String(o.tap_action ?? "none") as AppNotifTapAction;
  return {
    title: String(o.title ?? "").trim(),
    body: String(o.body ?? "").trim(),
    tap_action: tap === "tab" || tap === "screen" ? tap : "none",
    tap_tab: typeof o.tap_tab === "string" ? o.tap_tab : null,
    tap_screen_id: typeof o.tap_screen_id === "string" && o.tap_screen_id ? o.tap_screen_id : null,
    show_as_popup: o.show_as_popup !== false,
    send_push: o.send_push !== false,
  };
}

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s || null;
}

function bool(formData: FormData, name: string): boolean {
  return formData.get(name) === "on" || formData.get(name) === "true";
}

function parseUuidList(formData: FormData, name: string): string[] {
  return formData
    .getAll(name)
    .map((v) => v.toString())
    .filter((v) => /^[0-9a-f-]{36}$/i.test(v));
}

export async function createTemplate(formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name")) ?? "Untitled notification";
  const { data, error } = await supabase
    .from("app_notification_templates")
    .insert({ name, title: name, is_active: false })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  redirect(`/settings/app-notifications/${data.id}`);
}

export async function updateTemplate(id: string, formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();

  const tapAction = clean(formData.get("tap_action")) ?? "none";
  const tapTab = clean(formData.get("tap_tab"));
  const triggerType = clean(formData.get("trigger_type")) ?? "schedule";

  const { error } = await supabase
    .from("app_notification_templates")
    .update({
      name: clean(formData.get("name")) ?? "Untitled",
      title: clean(formData.get("title")) ?? "",
      body: clean(formData.get("body")) ?? "",
      is_active: bool(formData, "is_active"),
      audience: clean(formData.get("audience")) ?? "hosts",
      trigger_type: triggerType,
      schedule_days: triggerType === "schedule" ? Number(formData.get("schedule_days") || 0) : null,
      schedule_direction: triggerType === "schedule" ? clean(formData.get("schedule_direction")) ?? "before" : null,
      schedule_anchor: clean(formData.get("schedule_anchor")) ?? "event_date",
      schedule_send_time: clean(formData.get("schedule_send_time")) ?? "09:00",
      status_ids: triggerType === "status_change" ? parseUuidList(formData, "status_ids") : [],
      sched_status_ids: parseUuidList(formData, "sched_status_ids"),
      tap_action: tapAction,
      tap_tab: tapAction === "tab" && tapTab && (APP_NOTIF_TABS as readonly string[]).includes(tapTab) ? tapTab : null,
      tap_screen_id: tapAction === "screen" ? clean(formData.get("tap_screen_id")) : null,
      show_as_popup: bool(formData, "show_as_popup"),
      send_push: bool(formData, "send_push"),
      allow_demo_mode: bool(formData, "allow_demo_mode"),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  revalidatePath(`/settings/app-notifications/${id}`);
}

export async function deleteTemplate(id: string) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase.from("app_notification_templates").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  redirect("/settings/app-notifications");
}

export async function createScreen(formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name")) ?? "Untitled screen";
  const { data, error } = await supabase
    .from("app_notification_screens")
    .insert({ name, heading: name })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  redirect(`/settings/app-notifications/screens?edit=${data.id}`);
}

export async function updateScreen(id: string, formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const buttonsRaw = clean(formData.get("buttons_json")) ?? "[]";
  let buttons: unknown = [];
  try {
    buttons = JSON.parse(buttonsRaw);
  } catch {
    buttons = [];
  }
  const { error } = await supabase
    .from("app_notification_screens")
    .update({
      name: clean(formData.get("name")) ?? "Untitled",
      heading: clean(formData.get("heading")) ?? "",
      body_html: clean(formData.get("body_html")) ?? "",
      buttons,
      embed_source: clean(formData.get("embed_source")) ?? "none",
      custom_embed_html: clean(formData.get("custom_embed_html")),
      is_active: bool(formData, "is_active"),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  revalidatePath("/settings/app-notifications/screens");
}

export async function deleteScreen(id: string) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase.from("app_notification_screens").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
  revalidatePath("/settings/app-notifications/screens");
}

export async function saveCompanyBookingDefaults(formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("company_settings")
    .update({
      default_booking_url: clean(formData.get("default_booking_url")),
      default_booking_embed_html: clean(formData.get("default_booking_embed_html")),
    })
    .eq("id", true);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/app-notifications");
}

/** Preview only — never queues or sends. */
export async function previewTemplateAction(templateId: string, eventId: string) {
  await requireModule("settings", "view", { mode: "throw" });
  const admin = createAdminClient();
  return previewAppNotification(admin, templateId, eventId);
}

/** Staff test queue for one event. Does not call Expo if no tokens; marks through outbox. */
export async function queueTemplateForEvent(templateId: string, eventId: string) {
  await requireModule("settings", "edit", { mode: "throw" });
  const admin = createAdminClient();
  const result = await queueAppNotificationTemplate(admin, templateId, eventId, {
    triggerKey: `staff_test:${new Date().toISOString()}`,
    force: true,
  });
  revalidatePath(`/events/${eventId}`);
  return result;
}

/** Preview recipients for a manual send — never queues. */
export async function previewManualNotificationAction(input: { payload: unknown; audience: unknown }) {
  const me = await requireAppNotifAdmin();
  const admin = createAdminClient();
  const payload = parsePayload(input.payload);
  if (!payload.title) throw new Error("Title is required.");
  const audience = parseAudience(input.audience);
  if (audience.mode === "test_to_me") {
    audience.authUserIds = [me.userId];
  }
  return previewManualAppNotification(admin, payload, audience);
}

/**
 * Queue + drain a manual notification after an explicit confirm in the UI.
 * confirm must be true; broadcast-to-all and large audiences still go through this gate.
 */
export async function queueManualNotificationAction(input: {
  payload: unknown;
  audience: unknown;
  confirm: boolean;
}) {
  const me = await requireAppNotifAdmin();
  if (input.confirm !== true) throw new Error("Confirm the send before continuing.");
  const admin = createAdminClient();
  const payload = parsePayload(input.payload);
  if (!payload.title) throw new Error("Title is required.");
  const audience = parseAudience(input.audience);
  if (audience.mode === "all" && input.confirm !== true) {
    throw new Error("Broadcast to all users requires an explicit confirm.");
  }
  const result = await queueManualAppNotification(admin, payload, audience, {
    sentByAuthUserId: me.userId,
    source: "manual",
    drain: true,
  });
  revalidatePath("/settings/app-notifications");
  revalidatePath("/settings/app-notifications/send");
  return result;
}

/** Send a test notification only to the current admin's couple-app device tokens. */
export async function sendTestToMeAction(input: { payload: unknown; confirm: boolean }) {
  const me = await requireAppNotifAdmin();
  if (input.confirm !== true) throw new Error("Confirm the test send before continuing.");
  const admin = createAdminClient();
  const payload = parsePayload(input.payload);
  if (!payload.title) throw new Error("Title is required.");
  const result = await queueAppNotificationTestToUser(admin, payload, me.userId, {
    sentByAuthUserId: me.userId,
    source: "staff_test",
    drain: true,
  });
  revalidatePath("/settings/app-notifications/send");
  return result;
}

/** Search couple-app users (accounts with tokens or client/staff names) for the individual picker. */
export async function searchAppNotifUsersAction(query: string) {
  await requireAppNotifAdmin();
  const admin = createAdminClient();
  const q = query.trim().toLowerCase();
  const { data: tokens } = await admin.from("app_device_tokens").select("auth_user_id").eq("is_active", true).limit(500);
  const tokenIds = [...new Set(((tokens ?? []) as { auth_user_id: string }[]).map((t) => t.auth_user_id))];
  if (!tokenIds.length) return [] as { authUserId: string; label: string; hasToken: boolean }[];

  const { data: accts } = await admin
    .from("accounts")
    .select("auth_user_id, account_type, email, client_id, employee_id")
    .in("auth_user_id", tokenIds)
    .limit(500);

  const clientIds = [...new Set((accts ?? []).map((a) => a.client_id).filter(Boolean))] as string[];
  const empIds = [...new Set((accts ?? []).map((a) => a.employee_id).filter(Boolean))] as string[];
  const [{ data: clients }, { data: emps }] = await Promise.all([
    clientIds.length
      ? admin.from("clients").select("id, first_name, last_name, email").in("id", clientIds)
      : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null; email: string | null }[] }),
    empIds.length
      ? admin.from("employees").select("id, first_name, last_name, stage_name, email").in("id", empIds)
      : Promise.resolve({
          data: [] as {
            id: string;
            first_name: string | null;
            last_name: string | null;
            stage_name: string | null;
            email: string | null;
          }[],
        }),
  ]);
  const clientMap = new Map(
    (clients ?? []).map((c) => [
      c.id,
      {
        name: [c.first_name, c.last_name].filter(Boolean).join(" ").trim(),
        email: c.email ?? "",
      },
    ]),
  );
  const empMap = new Map(
    (emps ?? []).map((e) => [
      e.id,
      {
        name:
          (e.stage_name && e.stage_name.trim()) ||
          [e.first_name, e.last_name].filter(Boolean).join(" ").trim(),
        email: e.email ?? "",
      },
    ]),
  );

  const rows = (accts ?? []).map((a) => {
    let name = "";
    let email = (a.email as string | null) ?? "";
    if (a.account_type === "client" && a.client_id) {
      const c = clientMap.get(a.client_id as string);
      name = c?.name ?? "";
      email = email || c?.email || "";
    } else if (a.account_type === "staff" && a.employee_id) {
      const e = empMap.get(a.employee_id as string);
      name = e?.name ?? "";
      email = email || e?.email || "";
    }
    const label = [name, email, a.account_type].filter(Boolean).join(" · ");
    return { authUserId: a.auth_user_id as string, label, hasToken: true };
  });

  if (!q) return rows.slice(0, 40);
  return rows.filter((r) => r.label.toLowerCase().includes(q) || r.authUserId.includes(q)).slice(0, 40);
}
