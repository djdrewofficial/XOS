"use client";

import { useMemo, useState, useTransition } from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import SaveButton from "@/components/SaveButton";
import EntityPicker from "@/components/EntityPicker";
import { AUTO_CHECK_KEYS, AUTO_CHECK_LABELS, formatTimingLabel } from "@/lib/workflows";
import type { WorkflowRuleRow, WorkflowRow, WorkflowStageRow, WorkflowStepRow } from "@/lib/workflows";
import {
  addStage,
  addStep,
  deleteStep,
  publishWorkflow,
  removeStage,
  reorderStages,
  restoreStage,
  saveRules,
  setEventPageV2Enabled,
  setWorkflowsEnabled,
  updateStage,
  updateStep,
  updateWorkflowMeta,
} from "./actions";

type HelperOpt = { id: string; title: string };
type JourneyOpt = { id: string; name: string };
type Named = { id: string; name: string };

type Props = {
  workflowsEnabled: boolean;
  eventPageV2Enabled?: boolean;
  eventPageV2Ready?: boolean;
  workflows: WorkflowRow[];
  stages: WorkflowStageRow[];
  steps: WorkflowStepRow[];
  rules: WorkflowRuleRow[];
  helpers: HelperOpt[];
  journeys: JourneyOpt[];
  eventTypes: Named[];
  venues: Named[];
  packages: Named[];
  packageCategories: Named[];
  inquirySources: Named[];
  initialWorkflowId?: string;
};

export default function WorkflowsEditor(props: Props) {
  const [wfId, setWfId] = useState(props.initialWorkflowId ?? props.workflows[0]?.id ?? "");
  const [stageId, setStageId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const workflow = props.workflows.find((w) => w.id === wfId) ?? props.workflows[0] ?? null;
  const stages = useMemo(
    () => props.stages.filter((s) => s.workflow_id === workflow?.id).sort((a, b) => a.position - b.position),
    [props.stages, workflow?.id],
  );
  const activeStages = stages.filter((s) => s.is_active);
  const removedStages = stages.filter((s) => !s.is_active);
  const selectedStage =
    activeStages.find((s) => s.id === stageId) ??
    activeStages[0] ??
    null;
  const stageSteps = props.steps
    .filter((s) => s.stage_id === selectedStage?.id && s.is_active)
    .sort((a, b) => a.position - b.position);

  const draft =
    workflow &&
    (!workflow.published_at || new Date(workflow.updated_at) > new Date(workflow.published_at));

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id || !workflow) return;
    const oldIndex = activeStages.findIndex((s) => s.id === active.id);
    const newIndex = activeStages.findIndex((s) => s.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(activeStages, oldIndex, newIndex);
    const fd = new FormData();
    fd.set("workflow_id", workflow.id);
    fd.set("order", next.map((s) => s.id).join(","));
    startTransition(async () => {
      try {
        await reorderStages(fd);
      } catch (e) {
        window.alert(`Could not reorder stages: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }

  if (!workflow) {
    return (
      <div className="card p-6 text-sm text-zinc-500">
        No workflows yet. Apply migrations <code>00257_workflows.sql</code> and{" "}
        <code>00258_workflows_seed.sql</code>, then refresh.
      </div>
    );
  }

  const stageOrdinal = selectedStage
    ? activeStages.findIndex((s) => s.id === selectedStage.id) + 1
    : 0;

  return (
    <div className="space-y-6">
      {/* Feature flags */}
      <div className="grid gap-3 md:grid-cols-2">
        <form action={setWorkflowsEnabled} className="card flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-white">Use workflows on event pages</div>
            <p className="text-xs text-zinc-500">
              Off by default. When on, the stage tracker and next-step card read from the assigned workflow. When off,
              today&apos;s SigningChecklist gate stays.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" name="workflows_enabled" defaultChecked={props.workflowsEnabled} className="size-4 accent-brand" />
            Enabled
          </label>
          <SaveButton>Save flag</SaveButton>
        </form>
        <form action={setEventPageV2Enabled} className="card flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-white">Event redesign (v2)</div>
            <p className="text-xs text-zinc-500">
              Off by default. When on, the compact event page and the new Events list are used. Classic layouts stay
              when off. Field staff keep today&apos;s list scoped to their assigned events.
              {!props.eventPageV2Ready && (
                <> Apply migration <code className="rounded bg-black/5 px-1 dark:bg-white/10">00259_event_page_v2.sql</code> first.</>
              )}
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="event_page_v2"
              defaultChecked={!!props.eventPageV2Enabled}
              disabled={!props.eventPageV2Ready}
              className="size-4 accent-brand"
            />
            Enabled
          </label>
          <SaveButton disabled={!props.eventPageV2Ready}>Save flag</SaveButton>
        </form>
      </div>

      {/* Workflow tabs */}
      <div className="flex flex-wrap gap-2">
        {props.workflows.map((w) => (
          <button
            key={w.id}
            type="button"
            onClick={() => {
              setWfId(w.id);
              setStageId(null);
            }}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
              w.id === workflow.id
                ? "bg-brand text-white shadow-sm"
                : "border border-zinc-200 bg-white text-zinc-700 hover:border-brand/40 dark:border-white/10 dark:bg-white/[0.03] dark:text-zinc-200"
            }`}
          >
            {w.name}
          </button>
        ))}
      </div>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-zinc-900 dark:text-white">{workflow.name}</h2>
            {draft ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                Draft changes
              </span>
            ) : (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
                Published v{workflow.version}
              </span>
            )}
          </div>
          {workflow.description && <p className="mt-1 max-w-2xl text-sm text-zinc-500">{workflow.description}</p>}
          <p className="mt-1 text-[11px] text-zinc-400">
            Saved edits apply to event pages right away. Publish records a new version number.
          </p>
        </div>
        <form action={publishWorkflow}>
          <input type="hidden" name="workflow_id" value={workflow.id} />
          <SaveButton savedLabel="Published">Publish changes</SaveButton>
        </form>
      </div>

      {/* Meta */}
      <form action={updateWorkflowMeta} className="card grid gap-3 p-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <input type="hidden" name="workflow_id" value={workflow.id} />
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-zinc-500">Name</span>
          <input name="name" defaultValue={workflow.name} className="input w-full" required />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-zinc-500">Client journey</span>
          <select name="journey_type_id" defaultValue={workflow.journey_type_id ?? ""} className="input w-full">
            <option value="">— none —</option>
            {props.journeys.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </label>
        <SaveButton>Save</SaveButton>
        <label className="block text-sm md:col-span-3">
          <span className="mb-1 block text-xs font-medium text-zinc-500">Description</span>
          <textarea name="description" defaultValue={workflow.description ?? ""} rows={2} className="input w-full" />
        </label>
      </form>

      {/* Stages + editor */}
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <div className="card p-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="text-xs font-bold uppercase tracking-wide text-zinc-500">Stages</h3>
            <form action={addStage} className="flex items-center gap-1">
              <input type="hidden" name="workflow_id" value={workflow.id} />
              <input type="hidden" name="name" value="New stage" />
              <button type="submit" className="text-xs font-semibold text-brand hover:underline" disabled={pending}>
                + Add
              </button>
            </form>
          </div>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={activeStages.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              <ul className="space-y-1.5">
                {activeStages.map((s, i) => (
                  <SortableStageCard
                    key={s.id}
                    stage={s}
                    index={i}
                    stepCount={props.steps.filter((st) => st.stage_id === s.id && st.is_active).length}
                    selected={s.id === selectedStage?.id}
                    onSelect={() => setStageId(s.id)}
                  />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
          {removedStages.length > 0 && (
            <div className="mt-3 border-t border-zinc-100 pt-3 dark:border-white/10">
              {removedStages.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-sm text-zinc-400">
                  <span className="line-through">{s.name}</span>
                  <form action={restoreStage}>
                    <input type="hidden" name="stage_id" value={s.id} />
                    <input type="hidden" name="workflow_id" value={workflow.id} />
                    <button type="submit" className="text-[11px] font-semibold text-brand hover:underline">
                      Restore
                    </button>
                  </form>
                </div>
              ))}
              <p className="px-2 text-[11px] text-zinc-400">Removed from this workflow.</p>
            </div>
          )}
        </div>

        <div className="card p-4">
          {!selectedStage ? (
            <p className="text-sm text-zinc-500">Select or add a stage.</p>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">
                    Stage {stageOrdinal} of {activeStages.length}
                  </div>
                  <h3 className="text-lg font-bold text-zinc-900 dark:text-white">{selectedStage.name}</h3>
                </div>
                <form action={removeStage}>
                  <input type="hidden" name="stage_id" value={selectedStage.id} />
                  <input type="hidden" name="workflow_id" value={workflow.id} />
                  <button type="submit" className="text-xs font-semibold text-red-600 hover:underline">
                    Remove stage
                  </button>
                </form>
              </div>

              <form action={updateStage} className="mb-5 grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="stage_id" value={selectedStage.id} />
                <input type="hidden" name="workflow_id" value={workflow.id} />
                <label className="block text-sm sm:col-span-2">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-zinc-400">Rename</span>
                  <input name="name" defaultValue={selectedStage.name} className="input w-full" required />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-zinc-400">Starts when — status</span>
                  <select
                    name="entry_status_group"
                    defaultValue={selectedStage.entry_status_group ?? ""}
                    className="input w-full"
                  >
                    <option value="">Any</option>
                    <option value="leads">Leads</option>
                    <option value="pending">Pending</option>
                    <option value="booked">Booked</option>
                    <option value="lost">Lost</option>
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-zinc-400">Timing anchor</span>
                  <select
                    name="entry_timing_anchor"
                    defaultValue={selectedStage.entry_timing_anchor}
                    className="input w-full"
                  >
                    <option value="event_date">Event date</option>
                    <option value="booked_date">Booked date</option>
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-zinc-400">
                    Days offset
                  </span>
                  <input
                    name="entry_days_offset"
                    type="number"
                    defaultValue={selectedStage.entry_days_offset ?? ""}
                    placeholder="e.g. -7 = within 7 days before"
                    className="input w-full"
                  />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-zinc-400">
                    Primary button in this stage
                  </span>
                  <select
                    name="primary_helper_id"
                    defaultValue={selectedStage.primary_helper_id ?? ""}
                    className="input w-full"
                  >
                    <option value="">— none —</option>
                    {props.helpers.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.title}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="sm:col-span-2">
                  <SaveButton>Save stage</SaveButton>
                </div>
              </form>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-[11px] font-bold uppercase tracking-wide text-zinc-400 dark:border-white/10">
                      <th className="py-2 pr-2">Step</th>
                      <th className="py-2 pr-2">Timing</th>
                      <th className="py-2 pr-2">Owner</th>
                      <th className="py-2 pr-2">Completion</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stageSteps.map((step) => (
                      <StepEditorRow
                        key={step.id}
                        step={step}
                        workflowId={workflow.id}
                        helpers={props.helpers}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              <form action={addStep} className="mt-4 flex flex-wrap items-end gap-2 border-t border-zinc-100 pt-4 dark:border-white/10">
                <input type="hidden" name="stage_id" value={selectedStage.id} />
                <input type="hidden" name="workflow_id" value={workflow.id} />
                <label className="block min-w-[200px] flex-1 text-sm">
                  <span className="mb-1 block text-[11px] text-zinc-500">New step</span>
                  <input name="name" required placeholder="Step name" className="input w-full" />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] text-zinc-500">Owner</span>
                  <select name="owner" defaultValue="office" className="input">
                    <option value="office">Office</option>
                    <option value="crew">DJ / Crew</option>
                    <option value="couple">Couple</option>
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] text-zinc-500">Completion</span>
                  <select name="completion" defaultValue="manual" className="input">
                    <option value="manual">Manual</option>
                    <option value="auto">Auto</option>
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-[11px] text-zinc-500">Auto-check</span>
                  <select name="auto_check" defaultValue="staff_assigned" className="input">
                    {AUTO_CHECK_KEYS.map((k) => (
                      <option key={k} value={k}>
                        {AUTO_CHECK_LABELS[k] ?? k}
                      </option>
                    ))}
                  </select>
                </label>
                <SaveButton savedLabel="Added">+ Add step</SaveButton>
              </form>
              <p className="mt-2 text-[11px] text-zinc-400">
                Auto steps check themselves from XOS data. Manual steps are ticked by a person and logged.
              </p>
            </>
          )}
        </div>
      </div>

      {/* Assignment rules */}
      <RulesEditor
        workflows={props.workflows}
        rules={props.rules}
        journeys={props.journeys}
        eventTypes={props.eventTypes}
        venues={props.venues}
        packages={props.packages}
        packageCategories={props.packageCategories}
        inquirySources={props.inquirySources}
      />
    </div>
  );
}

function SortableStageCard({
  stage,
  index,
  stepCount,
  selected,
  onSelect,
}: {
  stage: WorkflowStageRow;
  index: number;
  stepCount: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stage.id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const timing =
    stage.entry_days_offset == null
      ? stage.entry_status_group
        ? `Status: ${stage.entry_status_group}`
        : "Always"
      : stage.entry_days_offset < 0
        ? `${Math.abs(stage.entry_days_offset)} days before`
        : stage.entry_days_offset === 0
          ? "After the event date"
          : `${stage.entry_days_offset} days after`;

  return (
    <li ref={setNodeRef} style={style} className={isDragging ? "opacity-60" : undefined}>
      <button
        type="button"
        onClick={onSelect}
        className={`flex w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
          selected
            ? "border-brand bg-brand/5 dark:bg-brand/10"
            : "border-zinc-200 bg-white hover:border-brand/30 dark:border-white/10 dark:bg-white/[0.02]"
        }`}
      >
        <span
          className="mt-0.5 cursor-grab touch-none text-zinc-300 dark:text-zinc-600"
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder"
        >
          ⋮⋮
        </span>
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-bold text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-zinc-900 dark:text-white">{stage.name}</span>
          <span className="block text-[11px] text-zinc-500">
            {timing} · {stepCount} step{stepCount === 1 ? "" : "s"}
          </span>
        </span>
      </button>
    </li>
  );
}

function StepEditorRow({
  step,
  workflowId,
  helpers,
}: {
  step: WorkflowStepRow;
  workflowId: string;
  helpers: HelperOpt[];
}) {
  const [open, setOpen] = useState(false);
  const ownerLabel = step.owner === "crew" ? "DJ" : step.owner === "couple" ? "Couple" : "Office";

  return (
    <>
      <tr className="border-b border-zinc-100 dark:border-white/5">
        <td className="py-2.5 pr-2 font-medium text-zinc-800 dark:text-zinc-100">{step.name}</td>
        <td className="py-2.5 pr-2 text-zinc-500">{formatTimingLabel(step)}</td>
        <td className="py-2.5 pr-2">
          <span className="rounded-md bg-brand/10 px-1.5 py-0.5 text-[11px] font-semibold text-brand dark:text-brand-lighter">
            {ownerLabel}
          </span>
        </td>
        <td className="py-2.5 pr-2 text-zinc-500">
          {step.completion === "auto" ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              Auto: {AUTO_CHECK_LABELS[step.auto_check ?? ""] ?? step.auto_check}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-zinc-300" />
              Manual check-off
            </span>
          )}
        </td>
        <td className="py-2.5">
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-xs font-semibold text-brand hover:underline">
            {open ? "Close" : "Edit"}
          </button>
          <form action={deleteStep} className="inline">
            <input type="hidden" name="step_id" value={step.id} />
            <input type="hidden" name="workflow_id" value={workflowId} />
            <button type="submit" className="ml-2 text-xs text-red-600 hover:underline">
              Delete
            </button>
          </form>
        </td>
      </tr>
      {open && (
        <tr className="border-b border-zinc-100 bg-zinc-50/80 dark:border-white/5 dark:bg-white/[0.02]">
          <td colSpan={5} className="p-3">
            <form action={updateStep} className="grid gap-2 sm:grid-cols-3">
              <input type="hidden" name="step_id" value={step.id} />
              <input type="hidden" name="workflow_id" value={workflowId} />
              <label className="block text-sm sm:col-span-3">
                <span className="mb-1 block text-[11px] text-zinc-500">Name</span>
                <input name="name" defaultValue={step.name} className="input w-full" required />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Timing anchor</span>
                <select name="timing_anchor" defaultValue={step.timing_anchor} className="input w-full">
                  <option value="event_date">Event date</option>
                  <option value="booked_date">Booked date</option>
                  <option value="stage_start">Stage start</option>
                  <option value="prior_step">Prior step</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Timing days</span>
                <input name="timing_days" type="number" defaultValue={step.timing_days ?? ""} className="input w-full" />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Owner</span>
                <select name="owner" defaultValue={step.owner} className="input w-full">
                  <option value="office">Office</option>
                  <option value="crew">DJ / Crew</option>
                  <option value="couple">Couple</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Completion</span>
                <select name="completion" defaultValue={step.completion} className="input w-full">
                  <option value="manual">Manual</option>
                  <option value="auto">Auto</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Auto-check</span>
                <select name="auto_check" defaultValue={step.auto_check ?? ""} className="input w-full">
                  <option value="">—</option>
                  {AUTO_CHECK_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {AUTO_CHECK_LABELS[k] ?? k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-[11px] text-zinc-500">Booking helper</span>
                <select name="helper_id" defaultValue={step.helper_id ?? ""} className="input w-full">
                  <option value="">—</option>
                  {helpers.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm sm:col-span-2">
                <span className="mb-1 block text-[11px] text-zinc-500">Built-in action</span>
                <select name="builtin_action" defaultValue={step.builtin_action ?? ""} className="input w-full">
                  <option value="">—</option>
                  <option value="copy_pay_link">Copy pay link</option>
                  <option value="generate_run_of_show">Generate run of show</option>
                  <option value="open_tab:staff">Open Staff tab</option>
                  <option value="open_tab:financials">Open Financials tab</option>
                  <option value="open_tab:logistics">Open Logistics tab</option>
                  <option value="open_tab:notes">Open Planning / Notes tab</option>
                  <option value="open_tab:documents">Open Documents tab</option>
                </select>
              </label>
              <div className="sm:col-span-3">
                <SaveButton>Save step</SaveButton>
              </div>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

type RuleDraft = {
  key: string;
  workflow_id: string;
  event_type_id: string | null;
  venue_id: string | null;
  package_id: string | null;
  package_category_id: string | null;
  inquiry_source_id: string | null;
};

function RulesEditor({
  workflows,
  rules,
  journeys,
  eventTypes,
  venues,
  packages,
  packageCategories,
  inquirySources,
}: {
  workflows: WorkflowRow[];
  rules: WorkflowRuleRow[];
  journeys: JourneyOpt[];
  eventTypes: Named[];
  venues: Named[];
  packages: Named[];
  packageCategories: Named[];
  inquirySources: Named[];
}) {
  const defaultWorkflowId = workflows.find((w) => w.is_default)?.id ?? workflows[0]?.id ?? "";
  const blankRule = (workflowId: string): RuleDraft => ({
    key: Math.random().toString(36).slice(2),
    workflow_id: workflowId,
    event_type_id: null,
    venue_id: null,
    package_id: null,
    package_category_id: null,
    inquiry_source_id: null,
  });
  const [rows, setRows] = useState<RuleDraft[]>(() =>
    rules.length
      ? rules
          .slice()
          .sort((a, b) => a.priority - b.priority)
          .map((r) => ({
            key: r.id,
            workflow_id: r.workflow_id,
            event_type_id: r.event_type_id,
            venue_id: r.venue_id,
            package_id: r.package_id,
            package_category_id: r.package_category_id,
            inquiry_source_id: r.inquiry_source_id,
          }))
      : [blankRule(defaultWorkflowId)],
  );
  const update = (key: string, patch: Partial<RuleDraft>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const isCatchAll = (r: RuleDraft) =>
    !r.event_type_id && !r.venue_id && !r.package_id && !r.package_category_id && !r.inquiry_source_id;

  const journeyByWorkflow = useMemo(() => {
    const map = new Map(workflows.map((w) => [w.id, w]));
    return map;
  }, [workflows]);

  const journeyName = (id: string | null | undefined) =>
    journeys.find((j) => j.id === id)?.name ?? "—";

  return (
    <section className="card overflow-hidden">
      <div className="bg-gradient-to-r from-brand to-brand-light px-4 py-2.5 text-sm font-semibold tracking-wide text-white">
        WHICH EVENTS GET WHICH WORKFLOW
      </div>
      <div className="p-4">
        <p className="mb-3 text-sm text-zinc-500">
          Rules run top to bottom. The first match wins. Leave a condition blank to ignore it. The last row should be the
          catch-all (Standard wedding).
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-[11px] font-bold uppercase tracking-wide text-zinc-400 dark:border-white/10">
                <th className="py-2 pr-2">#</th>
                <th className="py-2 pr-2">When</th>
                <th className="py-2 pr-2">Use workflow</th>
                <th className="py-2">Client journey</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const wf = journeyByWorkflow.get(row.workflow_id);
                const whenParts: string[] = [];
                if (row.venue_id)
                  whenParts.push(`Venue is ${venues.find((v) => v.id === row.venue_id)?.name ?? "the selected venue"}`);
                if (row.package_category_id)
                  whenParts.push(
                    `Package category is ${packageCategories.find((c) => c.id === row.package_category_id)?.name ?? "…"}`,
                  );
                if (row.package_id) whenParts.push(`Package is ${packages.find((p) => p.id === row.package_id)?.name ?? "…"}`);
                if (row.event_type_id)
                  whenParts.push(`Event type is ${eventTypes.find((t) => t.id === row.event_type_id)?.name ?? "…"}`);
                if (row.inquiry_source_id)
                  whenParts.push(
                    `Inquiry source is ${inquirySources.find((s) => s.id === row.inquiry_source_id)?.name ?? "…"}`,
                  );
                if (whenParts.length === 0) whenParts.push("Everything else");

                return (
                  <tr key={row.key} className="border-b border-zinc-100 align-top dark:border-white/5">
                    <td className="py-3 pr-2 font-semibold text-zinc-500">{i + 1}</td>
                    <td className="py-3 pr-2">
                      <div className="mb-1 text-zinc-700 dark:text-zinc-200">{whenParts.join(" · ")}</div>
                      <div className="grid gap-1 sm:grid-cols-2">
                        <EntityPicker
                          kind="venue"
                          name={`rule_venue_${row.key}`}
                          compact
                          placeholder="Any venue"
                          defaultValue={row.venue_id ?? ""}
                          defaultLabel={venues.find((v) => v.id === row.venue_id)?.name}
                          onChange={(venueId) => update(row.key, { venue_id: venueId || null })}
                        />
                        <select
                          className="input text-xs"
                          value={row.event_type_id ?? ""}
                          onChange={(e) => update(row.key, { event_type_id: e.target.value || null })}
                        >
                          <option value="">Any event type</option>
                          {eventTypes.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                        <select
                          className="input text-xs"
                          value={row.package_category_id ?? ""}
                          onChange={(e) => update(row.key, { package_category_id: e.target.value || null })}
                        >
                          <option value="">Any package category</option>
                          {packageCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <select
                          className="input text-xs"
                          value={row.inquiry_source_id ?? ""}
                          onChange={(e) => update(row.key, { inquiry_source_id: e.target.value || null })}
                        >
                          <option value="">Any inquiry source</option>
                          {inquirySources.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </td>
                    <td className="py-3 pr-2">
                      <select
                        className="input w-full"
                        value={row.workflow_id}
                        onChange={(e) => update(row.key, { workflow_id: e.target.value })}
                      >
                        {workflows.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="mt-1 text-[11px] text-red-600 hover:underline"
                        onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
                      >
                        Remove rule
                      </button>
                    </td>
                    <td className="py-3 text-zinc-500">
                      <span>{journeyName(wf?.journey_type_id)}</span>
                      <div className="text-[11px] text-zinc-400">{wf?.name ?? ""}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-secondary text-sm"
            onClick={() =>
              setRows((prev) => {
                // New rules go above the catch-all, or they could never match.
                const at = prev.findIndex(isCatchAll);
                const next = [...prev];
                next.splice(at < 0 ? next.length : at, 0, blankRule(workflows[0]?.id ?? ""));
                return next;
              })
            }
          >
            + Add rule
          </button>
          <form action={saveRules}>
            <input
              type="hidden"
              name="rules_json"
              value={JSON.stringify(rows)}
            />
            <SaveButton>Save rules</SaveButton>
          </form>
        </div>
        <p className="mt-3 text-[11px] text-zinc-400">
          Any single event can switch to another workflow from its Actions menu (Phase 3). The switch is logged in
          Activity, and finished steps carry over.
        </p>
      </div>
    </section>
  );
}
