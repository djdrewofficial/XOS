"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { AUTO_CHECKS } from "@/lib/workflows/checks";
import { canEditWorkflows } from "@/lib/workflows/access";
import { normalizeRuleRows } from "@/lib/workflows/matchRules";
import { isEventPageV2ColumnMissing } from "@/lib/eventPageV2/flag";

async function sb() {
  await requireModule("settings", "edit", { mode: "throw" });
  if (!canEditWorkflows(await getMe())) throw new Error("Only the owner or an admin can edit workflows.");
  return createClient();
}

function autoCheckFor(completion: "auto" | "manual", key: string | null): string | null {
  if (completion !== "auto") return null;
  if (!key || !(key in AUTO_CHECKS)) throw new Error("Pick an auto-check for an Auto step.");
  return key;
}

function clean(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function intOrNull(v: FormDataEntryValue | null): number | null {
  const s = clean(v);
  if (s == null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export async function setWorkflowsEnabled(formData: FormData) {
  const supabase = await sb();
  const enabled = formData.get("workflows_enabled") === "on";
  const { error } = await supabase.from("company_settings").update({ workflows_enabled: enabled }).eq("id", true);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/workflows");
  revalidatePath("/events");
}

export async function setEventPageV2Enabled(formData: FormData) {
  const supabase = await sb();
  const enabled = formData.get("event_page_v2") === "on";
  const { error } = await supabase.from("company_settings").update({ event_page_v2: enabled }).eq("id", true);
  if (error) {
    if (isEventPageV2ColumnMissing(error)) {
      throw new Error("Apply migration 00259_event_page_v2.sql first, then refresh.");
    }
    throw new Error(error.message);
  }
  revalidatePath("/settings/workflows");
  revalidatePath("/events");
}

export async function updateWorkflowMeta(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("workflow_id"));
  if (!id) throw new Error("Missing workflow");
  const { error } = await supabase
    .from("workflows")
    .update({
      name: clean(formData.get("name")) ?? "Untitled",
      description: clean(formData.get("description")),
      journey_type_id: clean(formData.get("journey_type_id")),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/workflows");
}

export async function publishWorkflow(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("workflow_id"));
  if (!id) throw new Error("Missing workflow");
  const { data: row } = await supabase.from("workflows").select("version").eq("id", id).maybeSingle();
  const { error } = await supabase
    .from("workflows")
    .update({
      version: (row?.version ?? 0) + 1,
      published_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/workflows");
}

export async function addStage(formData: FormData) {
  const supabase = await sb();
  const workflowId = clean(formData.get("workflow_id"));
  const name = clean(formData.get("name")) ?? "New stage";
  if (!workflowId) throw new Error("Missing workflow");
  const { data: existing } = await supabase
    .from("workflow_stages")
    .select("position")
    .eq("workflow_id", workflowId)
    .eq("is_active", true)
    .order("position", { ascending: false })
    .limit(1);
  const position = (existing?.[0]?.position ?? 0) + 1;
  const { error } = await supabase.from("workflow_stages").insert({
    workflow_id: workflowId,
    name,
    position,
    entry_status_group: "booked",
    entry_timing_anchor: "event_date",
    entry_days_offset: null,
  });
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function updateStage(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("stage_id"));
  const workflowId = clean(formData.get("workflow_id"));
  if (!id || !workflowId) throw new Error("Missing stage");
  const { error } = await supabase
    .from("workflow_stages")
    .update({
      name: clean(formData.get("name")) ?? "Stage",
      entry_status_group: clean(formData.get("entry_status_group")),
      entry_timing_anchor: clean(formData.get("entry_timing_anchor")) ?? "event_date",
      entry_days_offset: intOrNull(formData.get("entry_days_offset")),
      primary_helper_id: clean(formData.get("primary_helper_id")),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function removeStage(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("stage_id"));
  const workflowId = clean(formData.get("workflow_id"));
  if (!id || !workflowId) throw new Error("Missing stage");
  // Soft-remove so Settings can show "Removed from this workflow"
  const { error } = await supabase.from("workflow_stages").update({ is_active: false }).eq("id", id);
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function restoreStage(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("stage_id"));
  const workflowId = clean(formData.get("workflow_id"));
  if (!id || !workflowId) throw new Error("Missing stage");
  const { error } = await supabase.from("workflow_stages").update({ is_active: true }).eq("id", id);
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function reorderStages(formData: FormData) {
  const supabase = await sb();
  const workflowId = clean(formData.get("workflow_id"));
  const orderRaw = clean(formData.get("order"));
  if (!workflowId || !orderRaw) throw new Error("Missing order");
  const ids = orderRaw.split(",").filter(Boolean);
  for (let i = 0; i < ids.length; i++) {
    const { error } = await supabase
      .from("workflow_stages")
      .update({ position: i + 1 })
      .eq("id", ids[i])
      .eq("workflow_id", workflowId);
    if (error) throw new Error(error.message);
  }
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function addStep(formData: FormData) {
  const supabase = await sb();
  const stageId = clean(formData.get("stage_id"));
  const workflowId = clean(formData.get("workflow_id"));
  const name = clean(formData.get("name")) ?? "New step";
  if (!stageId || !workflowId) throw new Error("Missing stage");
  const { data: existing } = await supabase
    .from("workflow_steps")
    .select("position")
    .eq("stage_id", stageId)
    .order("position", { ascending: false })
    .limit(1);
  const position = (existing?.[0]?.position ?? -1) + 1;
  const completion = clean(formData.get("completion")) === "auto" ? "auto" : "manual";
  const autoCheck = autoCheckFor(completion, clean(formData.get("auto_check")));
  const { error } = await supabase.from("workflow_steps").insert({
    stage_id: stageId,
    name,
    position,
    timing_anchor: clean(formData.get("timing_anchor")) ?? "event_date",
    timing_days: intOrNull(formData.get("timing_days")),
    owner: clean(formData.get("owner")) ?? "office",
    completion,
    auto_check: autoCheck,
    helper_id: clean(formData.get("helper_id")),
    builtin_action: clean(formData.get("builtin_action")),
  });
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function updateStep(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("step_id"));
  const workflowId = clean(formData.get("workflow_id"));
  if (!id || !workflowId) throw new Error("Missing step");
  const completion = clean(formData.get("completion")) === "auto" ? "auto" : "manual";
  const autoCheck = autoCheckFor(completion, clean(formData.get("auto_check")));
  const { error } = await supabase
    .from("workflow_steps")
    .update({
      name: clean(formData.get("name")) ?? "Step",
      timing_anchor: clean(formData.get("timing_anchor")) ?? "event_date",
      timing_days: intOrNull(formData.get("timing_days")),
      owner: clean(formData.get("owner")) ?? "office",
      completion,
      auto_check: autoCheck,
      helper_id: clean(formData.get("helper_id")),
      builtin_action: clean(formData.get("builtin_action")),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function deleteStep(formData: FormData) {
  const supabase = await sb();
  const id = clean(formData.get("step_id"));
  const workflowId = clean(formData.get("workflow_id"));
  if (!id || !workflowId) throw new Error("Missing step");
  const { error } = await supabase.from("workflow_steps").delete().eq("id", id);
  if (error) throw new Error(error.message);
  await touchWorkflow(supabase, workflowId);
  revalidatePath("/settings/workflows");
}

export async function saveRules(formData: FormData) {
  const supabase = await sb();
  const raw = clean(formData.get("rules_json"));
  if (!raw) throw new Error("Missing rules");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid rules JSON");
  }
  const rows = normalizeRuleRows(parsed);

  // No transaction over PostgREST: snapshot the current rules so a failed insert
  // puts them back instead of leaving every event on the default workflow.
  const { data: previous, error: readErr } = await supabase.from("workflow_rules").select("*");
  if (readErr) throw new Error(readErr.message);
  const { error: delErr } = await supabase.from("workflow_rules").delete().neq("id", "00000000-0000-0000-0000-000000000000");
  if (delErr) throw new Error(delErr.message);
  if (rows.length) {
    const { error } = await supabase.from("workflow_rules").insert(rows);
    if (error) {
      if (previous?.length) await supabase.from("workflow_rules").insert(previous);
      throw new Error(error.message);
    }
  }
  revalidatePath("/settings/workflows");
}

async function touchWorkflow(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workflowId: string,
) {
  await supabase.from("workflows").update({ updated_at: new Date().toISOString() }).eq("id", workflowId);
}
