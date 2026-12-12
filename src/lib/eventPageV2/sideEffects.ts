/**
 * Plain-English side-effect lines for the send-confirm dialog (mockup 06).
 * Send actions themselves are listed under To / channels — this covers the rest
 * (status, journey, notified, dates, notes, demo mode, etc.).
 */

import type { HelperAction, HelperLookups } from "@/lib/helperSummary";

const FIELD_LABELS: Record<string, string> = {
  initial_contact_date: "Initial Contact Date",
  contract_sent_date: "Contract Sent Date",
  contract_due_date: "Contract Due Date",
  booked_date: "Date Booked",
  contract_signed_date: "Contract Signed",
  quote_sent_date: "Quote Sent",
  setup_time: "Setup Time",
  start_time: "Start Time",
  end_time: "End Time",
};

const SEND_TYPES = new Set([
  "send_email",
  "send_sms",
  "send_email_staff",
  "send_sms_staff",
  "send_app_demo",
  "send_app_notification",
]);

export type SideEffectLookups = HelperLookups & {
  journeys?: Record<string, string>;
  /** Optional staff first names for "marks Dimitri as notified". */
  staffNames?: string[];
};

/** Non-send consequences of running a helper. */
export function sideEffectLines(
  actions: HelperAction[] | null | undefined,
  lk: SideEffectLookups = {},
): string[] {
  const out: string[] = [];
  for (const a of actions ?? []) {
    if (!a.type || SEND_TYPES.has(a.type)) continue;
    switch (a.type) {
      case "set_status": {
        const name = (a.status_id && lk.statuses?.[a.status_id]) || "a new status";
        out.push(`sets status to ${name}`);
        break;
      }
      case "start_journey": {
        const journeyId = (a as { journey_type_id?: string }).journey_type_id;
        const name = (journeyId && lk.journeys?.[journeyId]) || "the client journey";
        out.push(`starts journey ${name}`);
        break;
      }
      case "mark_staff_notified":
      case "mark_notified": {
        if (lk.staffNames && lk.staffNames.length === 1) {
          out.push(`marks ${lk.staffNames[0]} as notified`);
        } else if (lk.staffNames && lk.staffNames.length > 1) {
          out.push(`marks ${lk.staffNames.length} crew as notified`);
        } else {
          out.push("marks assigned crew as notified");
        }
        break;
      }
      case "assign_employee":
        out.push(
          `assigns ${(a.employee_id && lk.employees?.[a.employee_id]) || "an employee"}${
            a.role ? ` as ${a.role}` : ""
          }`,
        );
        break;
      case "set_date":
        out.push(
          `sets ${FIELD_LABELS[a.field ?? ""] ?? a.field ?? "a date"}${a.value ? ` to ${a.value}` : ""}`,
        );
        break;
      case "set_time":
        out.push(
          `sets ${FIELD_LABELS[a.field ?? ""] ?? a.field ?? "a time"}${a.value ? ` to ${a.value}` : ""}`,
        );
        break;
      case "set_custom_date":
        out.push(
          `sets ${(a.definition_id && lk.dateDefs?.[a.definition_id]) || "a custom date"}${
            a.value ? ` to ${a.value}` : ""
          }`,
        );
        break;
      case "add_note":
        out.push("adds an entry to Activity");
        break;
      case "demo_mode_on":
        out.push("turns Demo Mode on");
        break;
      case "demo_mode_off":
        out.push("turns Demo Mode off");
        break;
      case "setup_before_start":
        out.push(`sets setup ${a.minutes ?? "?"} minutes before start`);
        break;
      case "set_salesperson":
        out.push(
          `sets salesperson to ${(a.employee_id && lk.employees?.[a.employee_id]) || "an employee"}`,
        );
        break;
      case "set_event_type":
        out.push("sets the event type");
        break;
      case "set_inquiry_source":
        out.push("sets the inquiry source");
        break;
      case "set_event_name":
        out.push("renames the event");
        break;
      case "run_helper":
        out.push("runs a follow-up helper");
        break;
      default:
        out.push(a.type.replace(/_/g, " "));
    }
  }
  return out;
}

/** One sentence for the grey confirm box: "This also …". */
export function sideEffectSummary(
  actions: HelperAction[] | null | undefined,
  lk: SideEffectLookups = {},
): string | null {
  const lines = sideEffectLines(actions, lk);
  if (lines.length === 0) return null;
  if (lines.length === 1) return `This also ${lines[0]}.`;
  if (lines.length === 2) return `This also ${lines[0]} and ${lines[1]}.`;
  const head = lines.slice(0, -1).join(", ");
  return `This also ${head}, and ${lines[lines.length - 1]}.`;
}
