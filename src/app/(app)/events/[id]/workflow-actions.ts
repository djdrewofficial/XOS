"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";

export async function markWorkflowStepDone(formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  const eventId = String(formData.get("event_id") ?? "");
  const stepId = String(formData.get("step_id") ?? "");
  if (!eventId || !stepId) throw new Error("Missing event or step");

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase.from("event_step_status").upsert(
    {
      event_id: eventId,
      step_id: stepId,
      done_at: new Date().toISOString(),
      done_by: user?.email ?? user?.id ?? "staff",
      source: "manual",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "event_id,step_id" },
  );
  if (error) throw new Error(error.message);

  revalidatePath(`/events/${eventId}`);
}

export async function setEventWorkflowOverride(formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  const eventId = String(formData.get("event_id") ?? "");
  const workflowId = String(formData.get("workflow_id") ?? "").trim();
  if (!eventId) throw new Error("Missing event");

  const supabase = await createClient();
  const { error } = await supabase
    .from("events")
    .update({
      workflow_id: workflowId || null,
      workflow_override: !!workflowId,
    })
    .eq("id", eventId);
  if (error) throw new Error(error.message);

  await supabase.from("event_logs").insert({
    event_id: eventId,
    actor: "staff",
    action: workflowId ? `workflow_override:${workflowId}` : "workflow_override:cleared",
  });

  revalidatePath(`/events/${eventId}`);
}
