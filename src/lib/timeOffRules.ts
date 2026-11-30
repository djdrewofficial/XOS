/* Pure time-off request rules. Mirrors staff_settings columns from migration
   00027 (feat_time_off, time_off_mode, advance days, auto-approve, allow delete).
   Admins managing records on an employee profile can override; employee
   self-requests must pass these checks. */

export type TimeOffMode = "any" | "advance_notice" | "none";

export type TimeOffSettings = {
  feat_time_off: boolean;
  time_off_mode: TimeOffMode;
  time_off_advance_days: number | null;
  time_off_auto_approve: boolean;
  time_off_allow_delete: boolean;
  time_off_terminology?: string | null;
};

export type TimeOffRequestInput = {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  /** America/New_York "today" as YYYY-MM-DD */
  today: string;
  settings: TimeOffSettings;
  /** Admin adding/editing on someone's profile can skip portal rules. */
  isAdminOverride?: boolean;
};

export type TimeOffRequestDecision =
  | { ok: true; status: "pending" | "approved" }
  | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Days between two YYYY-MM-DD dates (end - start). */
export function daysBetween(start: string, end: string): number {
  const a = Date.parse(`${start}T12:00:00Z`);
  const b = Date.parse(`${end}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.round((b - a) / 86_400_000);
}

export function normalizeTimeOffRange(startDate: string, endDate?: string | null): {
  startDate: string;
  endDate: string;
} | { error: string } {
  const start = (startDate ?? "").trim();
  const end = (endDate ?? start).trim() || start;
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) {
    return { error: "Pick a valid start and end date." };
  }
  if (end < start) return { error: "End date cannot be before the start date." };
  return { startDate: start, endDate: end };
}

/** Decide whether an employee self-request (or admin add with pending) is allowed,
    and whether it should land as pending or auto-approved. */
export function evaluateTimeOffRequest(input: TimeOffRequestInput): TimeOffRequestDecision {
  const range = normalizeTimeOffRange(input.startDate, input.endDate);
  if ("error" in range) return { ok: false, error: range.error };

  if (input.isAdminOverride) {
    return { ok: true, status: "pending" };
  }

  const s = input.settings;
  if (!s.feat_time_off) {
    return { ok: false, error: "Time off requests are turned off right now." };
  }
  if (s.time_off_mode === "none") {
    return { ok: false, error: "Time off requests are not allowed." };
  }
  if (range.startDate < input.today) {
    return { ok: false, error: "Time off cannot start in the past." };
  }
  if (s.time_off_mode === "advance_notice") {
    const need = Math.max(0, Number(s.time_off_advance_days ?? 0) || 0);
    const advance = daysBetween(input.today, range.startDate);
    if (!Number.isFinite(advance) || advance < need) {
      return {
        ok: false,
        error:
          need === 1
            ? "Requests need at least 1 day of advance notice."
            : `Requests need at least ${need} days of advance notice.`,
      };
    }
  }

  return { ok: true, status: s.time_off_auto_approve ? "approved" : "pending" };
}

/** Whether the employee may delete their own time-off row. Admins always can. */
export function canEmployeeDeleteTimeOff(opts: {
  settings: TimeOffSettings;
  rowStatus: string;
  isAdmin: boolean;
}): boolean {
  if (opts.isAdmin) return true;
  if (!opts.settings.feat_time_off) return false;
  if (!opts.settings.time_off_allow_delete) return false;
  // Pending and denied can be removed; approved stays unless admin removes it.
  return opts.rowStatus === "pending" || opts.rowStatus === "denied";
}

/** Parse staff_settings.notify_time_off into a list of office emails.
    Blank/null → fall back to companyFrom. Literal "NONE" → no emails. */
export function resolveTimeOffNotifyEmails(
  notifyTimeOff: string | null | undefined,
  companyFrom: string | null | undefined,
): string[] {
  const raw = (notifyTimeOff ?? "").trim();
  if (raw.toUpperCase() === "NONE") return [];
  const list = (raw || companyFrom || "")
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
  return [...new Set(list)];
}
