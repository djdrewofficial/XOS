import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/* Event intelligence: gather everything known about one event (basics, staff,
   package/add-ons, the planner timeline + songs + Q&A) into a text context for
   Run of Show and other server-side AI. The Planning-tab AI Assistant card was
   removed in Phase 0. Server-only. */

const clamp = (s: string | null | undefined, n: number) =>
  s && s.length > n ? s.slice(0, n) + " …[truncated]" : s || "";

type Row = Record<string, unknown>;
const pick = (r: unknown, k: string) => (r as Row | null)?.[k];
const nameOf = (e: unknown) => {
  const x = e as { first_name?: string; last_name?: string; stage_name?: string } | null;
  return x ? x.stage_name || [x.first_name, x.last_name].filter(Boolean).join(" ") : "";
};

export async function buildEventContext(
  sb: SupabaseClient,
  eventId: string,
  opts: { transcriptChars?: number } = {},
): Promise<string> {
  void opts.transcriptChars;
  const { selectEventRow } = await import("@/lib/eventSource");
  const { data: e } = await selectEventRow(
    sb,
    eventId,
    `name, event_date, setup_time, start_time, end_time, guest_count, planning_seeded, custom_fields,
       event_type:event_types(name), status:event_statuses(name), venue:venues(name,address,city),
       package:packages(name), salesperson:employees(first_name,last_name,stage_name)`,
  );
  if (!e) return "";

  const [{ data: ecs }, { data: staff }, { data: addons }, { data: secs }, { data: songs }, { data: qs }, { data: ans }] =
    await Promise.all([
      sb.from("event_clients").select("role,is_primary,client:clients(id,first_name,last_name,email,cell_phone)").eq("event_id", eventId),
      sb.from("event_staff").select("role,employee:employees!event_staff_employee_id_fkey(first_name,last_name,stage_name)").eq("event_id", eventId),
      sb.from("event_addons").select("quantity,addon:addons(name)").eq("event_id", eventId),
      sb.from("planning_sections").select("id,title,time_label,section_type,intro,sort_order").eq("event_id", eventId).order("sort_order"),
      sb.from("planning_songs").select("section_id,title,artist,note,must_play,do_not_play,requested_by,sort_order").eq("event_id", eventId).order("sort_order"),
      sb.from("planning_questions").select("id,section_id,prompt").eq("event_id", eventId),
      sb.from("planning_question_answers").select("question_id,answer,answered_by").eq("event_id", eventId),
    ]);

  const L: string[] = [];
  L.push(`# EVENT: ${pick(e, "name") ?? "(unnamed)"}`);
  L.push(`Date: ${pick(e, "event_date") ?? "?"} · Setup ${pick(e, "setup_time") ?? "?"} · Start ${pick(e, "start_time") ?? "?"} · End ${pick(e, "end_time") ?? "?"}`);
  L.push(`Type: ${nameField(e, "event_type")} · Status: ${nameField(e, "status")} · Guests: ${pick(e, "guest_count") ?? "?"}`);
  const v = pick(e, "venue") as { name?: string; address?: string; city?: string } | null;
  const venueBits = [v?.name, v?.city].filter(Boolean).join(", ");
  L.push(`Venue: ${venueBits || "?"}${v?.address ? ` ${v.address}` : ""}`);
  L.push(`Package: ${nameField(e, "package")}`);
  L.push(`Salesperson: ${nameOf(pick(e, "salesperson")) || "?"}`);

  const clients = (ecs ?? [])
    .map((c) => `${nameOf(pick(c, "client"))}${pick(c, "role") ? ` (${pick(c, "role")})` : ""}`)
    .filter(Boolean);
  if (clients.length) L.push(`Clients: ${clients.join(", ")}`);

  const staffList = (staff ?? []).map((s) => `${nameOf(pick(s, "employee"))} — ${pick(s, "role") ?? "Staff"}`).filter((x) => x.trim() !== "— Staff");
  L.push(`\n## STAFF WORKING\n${staffList.length ? staffList.map((s) => `- ${s}`).join("\n") : "- (none assigned)"}`);

  const addonList = (addons ?? []).map((a) => `${(pick(a, "addon") as { name?: string })?.name ?? "Add-on"}${(pick(a, "quantity") as number) > 1 ? ` ×${pick(a, "quantity")}` : ""}`);
  if (addonList.length) L.push(`\n## ADD-ONS\n${addonList.map((a) => `- ${a}`).join("\n")}`);

  // Planner timeline
  if (pick(e, "planning_seeded")) {
    const ansByQ = new Map(
      (ans ?? []).map((a) => [pick(a, "question_id") as string, pick(a, "answer") as string]),
    );
    const qById = new Map((qs ?? []).map((q) => [pick(q, "id") as string, q]));
    const songsBySec = new Map<string, Row[]>();
    for (const s of songs ?? []) {
      const sid = pick(s, "section_id") as string;
      const arr = songsBySec.get(sid) ?? [];
      arr.push(s as Row);
      songsBySec.set(sid, arr);
    }
    const qBySec = new Map<string, Row[]>();
    for (const q of qs ?? []) {
      const sid = pick(q, "section_id") as string;
      const arr = qBySec.get(sid) ?? [];
      arr.push(q as Row);
      qBySec.set(sid, arr);
    }
    L.push(`\n## PLANNER TIMELINE (XOS)`);
    for (const sec of secs ?? []) {
      const sid = pick(sec, "id") as string;
      L.push(`\n### ${pick(sec, "time_label") ? `[${pick(sec, "time_label")}] ` : ""}${pick(sec, "title") ?? "Section"}`);
      if (pick(sec, "intro")) L.push(`${clamp(pick(sec, "intro") as string, 400)}`);
      for (const q of qBySec.get(sid) ?? []) {
        const a = ansByQ.get(pick(q, "id") as string);
        if (a && a.trim()) L.push(`- ${pick(q, "prompt")}: ${a}`);
      }
      for (const s of songsBySec.get(sid) ?? []) {
        const tags = [pick(s, "must_play") ? "MUST-PLAY" : "", pick(s, "do_not_play") ? "DO-NOT-PLAY" : ""].filter(Boolean).join("/");
        const note = pick(s, "note");
        L.push(`- ♪ ${pick(s, "title")}${pick(s, "artist") ? ` — ${pick(s, "artist")}` : ""}${tags ? ` [${tags}]` : ""}${note ? ` (${note})` : ""}`);
      }
    }
    // unattached answers (questions with no section match)
    void qById;
  } else if ((pick(e, "custom_fields") as Record<string, unknown>)?.vibo_link) {
    L.push(`\n## PLANNER: Vibo (legacy). Vibo link: ${(pick(e, "custom_fields") as Record<string, string>).vibo_link}. Timeline/music live in Vibo (or an uploaded PDF) — not in XOS.`);
  } else {
    L.push(`\n## PLANNER: not started.`);
  }

  L.push("\n## OMITTED\nCall transcripts and internal notes are not included.");

  return L.join("\n");
}

function nameField(e: unknown, key: string): string {
  const x = (e as Row)?.[key] as { name?: string } | null;
  return x?.name ?? "?";
}

