/**
 * Auto-check library for workflow steps.
 * Each check is a pure function over WorkflowEventFacts — unit-tested, no I/O.
 * New checks are added here; Settings only picks which ones to use.
 */
import type { WorkflowEventFacts } from "./types";
import {
  clientOwesAmount,
  venueBalanceOpen,
  venueLabelForSteps,
  venueOwesAmount,
} from "./moneyFacts";

export type AutoCheckResult = {
  done: boolean;
  /** Short status line under the step title (mockup 01). */
  statusText: string;
};

export type AutoCheckFn = (event: WorkflowEventFacts) => AutoCheckResult;

function ok(done: boolean, yes: string, no: string): AutoCheckResult {
  return { done, statusText: done ? yes : no };
}

export const AUTO_CHECKS: Record<string, AutoCheckFn> = {
  client_contact_on_file(event) {
    const c = event.client;
    const hasName = !!(c?.first_name || c?.last_name);
    const hasPhone = !!(c?.cell_phone && String(c.cell_phone).replace(/\D/g, "").length >= 10);
    const hasEmail = !!(c?.email && c.email.includes("@"));
    return ok(hasName && hasPhone && hasEmail, "Contact on file", "Name, phone, or email missing");
  },

  date_and_venue_set(event) {
    return ok(!!event.event_date && !!event.venue_id, "Date and venue set", "Date or venue missing");
  },

  package_chosen(event) {
    return ok(event.has_package, "Package chosen", "No package yet");
  },

  quote_sent(event) {
    return ok(!!event.quote_sent_date, `Quote sent ${event.quote_sent_date}`, "Quote not sent yet");
  },

  contract_not_sent(event) {
    // Done when the "still need to send" step is cleared — i.e. contract WAS sent.
    // Named to match the mockup checklist wording in Quoted.
    return ok(!!event.contract_sent_date || !!event.contract_signed_date, "Contract sent", "Contract not sent yet");
  },

  contract_signed(event) {
    return ok(
      !!event.contract_signed_date || event.has_signed_document,
      event.contract_signed_date ? `Signed ${event.contract_signed_date}` : "Signed document on file",
      "Not signed yet",
    );
  },

  deposit_paid(event) {
    const target = Number(event.deposit_value) || 0;
    const paid = Number(event.payments_approved_total) || 0;
    if (target <= 0) {
      return ok(paid > 0, "Payment received", "No payment yet");
    }
    return ok(paid + 0.009 >= target, `$${paid.toFixed(0)} received`, `Need $${target.toFixed(0)} retainer`);
  },

  client_owes_zero(event) {
    const clientAmt = clientOwesAmount(event);
    if (clientAmt <= 0.009) {
      // Client side clear: if the venue still owes, surface that instead of
      // pretending the whole event is paid (Money tab already splits payers).
      if (venueBalanceOpen(event)) {
        const v = venueOwesAmount(event);
        return {
          done: false,
          statusText: `Venue balance due $${v.toFixed(0)}, ${venueLabelForSteps(event)}`,
        };
      }
      return ok(true, "Balance at $0", "Client owes $0");
    }
    return ok(false, "Balance at $0", `Client owes $${clientAmt.toFixed(0)}`);
  },

  balance_schedule_ok(event) {
    // Lightweight: not overdue if the client (or overall) balance is 0.
    // Full schedule rules land with payment reminders / Needs attention later.
    if (clientOwesAmount(event) <= 0.009 && !venueBalanceOpen(event)) {
      return ok(true, "Paid in full", "");
    }
    if (!event.event_date) return ok(false, "", "No event date");
    return ok(true, "Schedule open", "Balance still due");
  },

  status_booked(event) {
    return ok(event.status_group === "booked", "Booked", "Not in Booked group");
  },

  journey_started(event) {
    return ok(!!event.journey_type_id, "Journey set", "No journey on this event");
  },

  staff_assigned(event) {
    const n = event.staff.length;
    return ok(n > 0, n === 1 ? "1 crew assigned" : `${n} crew assigned`, "No staff assigned");
  },

  staff_notified(event) {
    if (event.staff.length === 0) return ok(false, "", "No staff to notify");
    const all = event.staff.every((s) => !!s.notified_at);
    const some = event.staff.filter((s) => s.notified_at).length;
    return ok(all, "All crew notified", `${some} of ${event.staff.length} notified`);
  },

  staff_confirmed(event) {
    if (event.staff.length === 0) return ok(false, "", "No staff to confirm");
    const all = event.staff.every((s) => !!s.confirmed_at);
    const some = event.staff.filter((s) => s.confirmed_at).length;
    return ok(all, "All crew confirmed", `${some} of ${event.staff.length} confirmed`);
  },

  staff_times_set(event) {
    if (event.staff.length === 0) return ok(false, "", "No staff times");
    const all = event.staff.every((s) => !!s.start_time);
    return ok(all, "Arrival times set", "No staff times on the assignment");
  },

  planner_started(event) {
    return ok(event.planner_started, "Planner started", "Planner not started");
  },

  planner_complete(event) {
    return ok(event.planner_complete, "Planner complete", "Planner still open");
  },

  run_of_show_generated(event) {
    return ok(event.has_run_of_show, "Run of show built", "Run of show not built yet");
  },

  run_of_show_ready(event) {
    return ok(event.run_of_show_ready, "Run of show ready", "Planning checklist still open");
  },

  gear_packed(event) {
    if (event.equipment_count === 0) return ok(false, "", "Load list empty");
    return ok(
      event.packed_equipment_count >= event.equipment_count,
      "Load list packed",
      `${event.packed_equipment_count} of ${event.equipment_count} packed`,
    );
  },

  crew_hours_approved(event) {
    if (event.staff.length === 0) return ok(false, "", "No crew hours");
    const all = event.staff.every((s) => s.timesheet_status === "approved" || s.timesheet_status === "paid");
    return ok(all, "Hours approved", "Hours not approved");
  },
};

export const AUTO_CHECK_KEYS = Object.keys(AUTO_CHECKS).sort();

export const AUTO_CHECK_LABELS: Record<string, string> = {
  client_contact_on_file: "Client contact on file",
  date_and_venue_set: "Date and venue set",
  package_chosen: "Package chosen",
  quote_sent: "Quote sent",
  contract_not_sent: "Contract sent (clears “not sent yet”)",
  contract_signed: "Contract signed",
  deposit_paid: "Deposit / retainer paid",
  client_owes_zero: "Client owes $0",
  balance_schedule_ok: "Balance schedule on track",
  status_booked: "Status in Booked group",
  journey_started: "Client journey started",
  staff_assigned: "Staff assigned",
  staff_notified: "Staff notified",
  staff_confirmed: "Staff confirmed",
  staff_times_set: "Staff arrival times set",
  planner_started: "Planner started",
  planner_complete: "Planner complete",
  run_of_show_generated: "Run of show generated",
  run_of_show_ready: "Run of show readiness checklist clean",
  gear_packed: "Gear / load list packed",
  crew_hours_approved: "Crew hours approved",
};

export function runAutoCheck(key: string | null | undefined, event: WorkflowEventFacts): AutoCheckResult {
  if (!key) return { done: false, statusText: "No auto-check" };
  const fn = AUTO_CHECKS[key];
  if (!fn) return { done: false, statusText: `Unknown check: ${key}` };
  return fn(event);
}
