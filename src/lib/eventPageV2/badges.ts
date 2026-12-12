/**
 * Amber tab badges = count of open workflow to-dos whose action lives in that tab.
 * Same open-step set as the Overview checklist (evaluated steps with done=false).
 */

import type { EvaluatedStep } from "@/lib/workflows";
import type { EventV2Tab } from "./tabs";

/** Classic open_tab:* / builtin targets → v2 tab. */
const LEGACY_OPEN_TAB_TO_V2: Record<string, EventV2Tab> = {
  staff: "crew",
  vendors: "crew",
  logistics: "crew",
  financials: "money",
  notes: "planning",
  documents: "files",
  comms: "messages",
  client: "client",
  details: "overview",
  booking: "activity",
  photobooth: "photobooth",
};

/** Built-in actions that are not open_tab:* but clearly belong to a tab. */
const BUILTIN_TO_V2: Record<string, EventV2Tab> = {
  copy_pay_link: "money",
  generate_run_of_show: "planning",
};

/** Auto-check keys → tab when there is no builtin / open_tab action. */
const AUTO_CHECK_TO_V2: Record<string, EventV2Tab> = {
  deposit_paid: "money",
  client_owes_zero: "money",
  balance_schedule_ok: "money",
  venue_paid: "money",
  staff_assigned: "crew",
  staff_notified: "crew",
  staff_confirmed: "crew",
  staff_times_set: "crew",
  gear_packed: "crew",
  crew_hours_approved: "crew",
  planner_started: "planning",
  planner_complete: "planning",
  run_of_show_generated: "planning",
  run_of_show_ready: "planning",
  contract_signed: "files",
  contract_not_sent: "files",
  quote_sent: "files",
  client_contact_on_file: "client",
  date_and_venue_set: "overview",
  package_chosen: "money",
};

/**
 * Which v2 tab an open step should badge. Returns null when the step has no
 * clear home (manual office chores without an action stay on Overview only).
 */
export function tabForOpenStep(step: EvaluatedStep["step"]): EventV2Tab | null {
  const builtin = step.builtin_action;
  if (builtin) {
    if (builtin.startsWith("open_tab:")) {
      const legacy = builtin.slice("open_tab:".length);
      return LEGACY_OPEN_TAB_TO_V2[legacy] ?? null;
    }
    if (BUILTIN_TO_V2[builtin]) return BUILTIN_TO_V2[builtin];
  }
  if (step.auto_check && AUTO_CHECK_TO_V2[step.auto_check]) {
    return AUTO_CHECK_TO_V2[step.auto_check];
  }
  // Helpers without a tab hint: crew helpers often send staff details.
  if (step.helper_id && step.owner === "crew") return "crew";
  if (step.helper_id && step.owner === "couple") return "planning";
  return null;
}

/** Amber badge counts keyed by v2 tab id. Tabs with 0 are omitted. */
export function badgeCountsForOpenSteps(steps: EvaluatedStep[]): Partial<Record<EventV2Tab, number>> {
  const counts: Partial<Record<EventV2Tab, number>> = {};
  for (const row of steps) {
    if (row.done) continue;
    const tab = tabForOpenStep(row.step);
    if (!tab || tab === "overview") continue;
    counts[tab] = (counts[tab] ?? 0) + 1;
  }
  return counts;
}
