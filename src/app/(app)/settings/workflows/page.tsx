import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { canEditWorkflows } from "@/lib/workflows/access";
import WorkflowsEditor from "./WorkflowsEditor";
import { isEventPageV2ColumnMissing } from "@/lib/eventPageV2/flag";
import type {
  WorkflowRow,
  WorkflowRuleRow,
  WorkflowStageRow,
  WorkflowStepRow,
} from "@/lib/workflows";

export const dynamic = "force-dynamic";

type Flags = { workflows_enabled?: boolean | null; event_page_v2?: boolean | null };

/** Until migration 00259 adds event_page_v2, fall back so workflows_enabled still reads. */
async function loadFlags(supabase: Awaited<ReturnType<typeof createClient>>) {
  const full = await supabase.from("company_settings").select("workflows_enabled, event_page_v2").eq("id", true).maybeSingle();
  if (isEventPageV2ColumnMissing(full.error)) {
    const legacy = await supabase.from("company_settings").select("workflows_enabled").eq("id", true).maybeSingle();
    return { data: legacy.data as Flags | null, error: legacy.error, v2ColumnMissing: true };
  }
  return { data: full.data as Flags | null, error: full.error, v2ColumnMissing: false };
}

export default async function WorkflowsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ wf?: string }>;
}) {
  await requireModule("settings", "view", { mode: "redirect" });
  if (!canEditWorkflows(await getMe())) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Workflows</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          Only the owner or an admin can edit workflows.
        </div>
      </div>
    );
  }
  const sp = await searchParams;
  const supabase = await createClient();

  const [
    { data: settings, error: settingsErr, v2ColumnMissing },
    { data: workflows, error: wfErr },
    { data: stages },
    { data: steps },
    { data: rules },
    { data: helpers },
    { data: journeys },
    { data: eventTypes },
    { data: packages },
    { data: packageCategories },
    { data: inquirySources },
  ] = await Promise.all([
    loadFlags(supabase),
    supabase.from("workflows").select("*").order("sort_order"),
    supabase.from("workflow_stages").select("*").order("position"),
    supabase.from("workflow_steps").select("*").order("position"),
    supabase.from("workflow_rules").select("*").order("priority"),
    supabase.from("booking_helpers").select("id, title").eq("is_active", true).order("position"),
    supabase.from("journey_types").select("id, name").eq("is_active", true).order("sort_order"),
    supabase.from("event_types").select("id, name").eq("is_active", true).order("name"),
    supabase.from("packages").select("id, name").eq("is_active", true).order("display_order"),
    supabase.from("package_categories").select("id, name").order("name"),
    supabase.from("inquiry_sources").select("id, name").eq("is_active", true).order("name"),
  ]);

  const ruleVenueIds = [...new Set((rules ?? []).map((r) => r.venue_id as string | null).filter((v): v is string => !!v))];
  const { data: venues } = ruleVenueIds.length
    ? await supabase.from("venues").select("id, name").in("id", ruleVenueIds)
    : { data: [] as { id: string; name: string }[] };

  const missingTables =
    settingsErr?.message?.includes("workflows_enabled") ||
    wfErr?.message?.toLowerCase().includes("does not exist") ||
    wfErr?.code === "42P01";
  const eventPageV2Ready = !v2ColumnMissing;

  if (missingTables) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Workflows</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Apply migrations{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00257_workflows.sql</code> and{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00258_workflows_seed.sql</code> in the
            Supabase SQL editor (Drew approves production applies), then refresh this page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1200px]">
      <div className="mb-1 text-xs text-zinc-400">
        <Link href="/settings/general" className="hover:text-brand">
          Settings
        </Link>{" "}
        / Workflows
      </div>
      <h1 className="page-title mb-1">Workflows</h1>
      <p className="mb-5 text-sm text-zinc-500">
        Stages and steps for the office and crew, from first contact to after the event. Couple-facing onboarding still
        lives in{" "}
        <Link href="/settings/journeys" className="font-semibold text-brand underline dark:text-brand-lighter">
          Journey Types
        </Link>
        ; each workflow can point at one. Primary buttons are booking helpers.
      </p>

      <WorkflowsEditor
        workflowsEnabled={!!settings?.workflows_enabled}
        eventPageV2Enabled={eventPageV2Ready && !!(settings as { event_page_v2?: boolean } | null)?.event_page_v2}
        eventPageV2Ready={eventPageV2Ready}
        workflows={(workflows ?? []) as WorkflowRow[]}
        stages={(stages ?? []) as WorkflowStageRow[]}
        steps={(steps ?? []) as WorkflowStepRow[]}
        rules={(rules ?? []) as WorkflowRuleRow[]}
        helpers={(helpers ?? []) as { id: string; title: string }[]}
        journeys={(journeys ?? []) as { id: string; name: string }[]}
        eventTypes={(eventTypes ?? []) as { id: string; name: string }[]}
        venues={(venues ?? []) as { id: string; name: string }[]}
        packages={(packages ?? []) as { id: string; name: string }[]}
        packageCategories={(packageCategories ?? []) as { id: string; name: string }[]}
        inquirySources={(inquirySources ?? []) as { id: string; name: string }[]}
        initialWorkflowId={sp.wf}
      />
    </div>
  );
}
