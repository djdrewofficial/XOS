/* Who's-working schedule helpers: date windows, "on the books" filters,
   per-person message bodies, and send-preview recipient selection.
   Pure where possible so tests never touch Mailgun / HighLevel. */

export const STAFF_SCHEDULE_TZ = "America/New_York";

export type ScheduleStatusFlags = {
  counts_availability?: boolean | null;
  is_booked_group?: boolean | null;
  name?: string | null;
};

export type ScheduleEventLite = {
  id: string;
  name: string | null;
  event_date: string | null;
  start_time: string | null;
  archived_at?: string | null;
  status?: ScheduleStatusFlags | null;
  venue?: { name?: string | null } | null;
};

export type ScheduleAssignment = {
  employee_id: string;
  role: string | null;
  event: ScheduleEventLite | null;
};

export type ScheduleEmployee = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  stage_name: string | null;
  email: string | null;
  phone: string | null;
  is_active: boolean;
};

export type ScheduleLine = {
  employeeId: string;
  eventId: string;
  eventName: string;
  eventDate: string;
  startTime: string | null;
  venueName: string | null;
  role: string | null;
};

export type ScheduleRecipientPreview = {
  employeeId: string;
  name: string;
  email: string | null;
  phone: string | null;
  willEmail: boolean;
  willSms: boolean;
  skipReason: string | null;
  lines: ScheduleLine[];
  emailSubject: string;
  emailBodyHtml: string;
  smsBody: string;
};

/** Calendar "today" in America/New_York as YYYY-MM-DD. */
export function nyToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STAFF_SCHEDULE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Default window: today through six days later (the coming week) in NY. */
export function defaultScheduleRange(today: string = nyToday()): { from: string; to: string } {
  return { from: today, to: addDays(today, 6) };
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Events that count as the working schedule: not archived, and either marked
    to count for availability or in the booked status group. Leads, lost, and
    cancelled statuses typically have both flags false, so they are excluded. */
export function isWorkingScheduleEvent(ev: ScheduleEventLite | null | undefined): boolean {
  if (!ev || !ev.event_date) return false;
  if (ev.archived_at) return false;
  const st = ev.status;
  if (!st) return false;
  return !!(st.counts_availability || st.is_booked_group);
}

export function assignmentInRange(
  a: ScheduleAssignment,
  from: string,
  to: string,
): boolean {
  if (!isWorkingScheduleEvent(a.event)) return false;
  const d = a.event!.event_date!;
  return d >= from && d <= to;
}

export function collectScheduleLines(
  assignments: ScheduleAssignment[],
  from: string,
  to: string,
): ScheduleLine[] {
  const lines: ScheduleLine[] = [];
  for (const a of assignments) {
    if (!assignmentInRange(a, from, to)) continue;
    const ev = a.event!;
    lines.push({
      employeeId: a.employee_id,
      eventId: ev.id,
      eventName: ev.name?.trim() || "Event",
      eventDate: ev.event_date!,
      startTime: ev.start_time,
      venueName: ev.venue?.name?.trim() || null,
      role: a.role?.trim() || null,
    });
  }
  lines.sort((a, b) => {
    if (a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? -1 : 1;
    return (a.startTime ?? "").localeCompare(b.startTime ?? "");
  });
  return lines;
}

export function displayName(emp: ScheduleEmployee): string {
  const full = `${emp.first_name ?? ""} ${emp.last_name ?? ""}`.trim();
  return full || emp.stage_name || "Staff";
}

export function formatScheduleTime(t: string | null | undefined): string {
  if (!t) return "";
  const d = new Date(`1970-01-01T${t}`);
  if (Number.isNaN(d.getTime())) return t.slice(0, 5);
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function formatScheduleDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatLinePlain(line: ScheduleLine): string {
  const time = formatScheduleTime(line.startTime);
  const parts = [
    formatScheduleDate(line.eventDate),
    time || null,
    line.eventName,
    line.venueName,
    line.role ? `(${line.role})` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

export function buildScheduleEmail(opts: {
  firstName: string;
  from: string;
  to: string;
  lines: ScheduleLine[];
}): { subject: string; bodyHtml: string } {
  const rangeLabel =
    opts.from === opts.to
      ? formatScheduleDate(opts.from)
      : `${formatScheduleDate(opts.from)} – ${formatScheduleDate(opts.to)}`;
  const subject = `Your schedule · ${rangeLabel}`;
  const list = opts.lines.length
    ? `<ul>${opts.lines
        .map((l) => `<li>${esc(formatLinePlain(l))}</li>`)
        .join("")}</ul>`
    : "<p>No events assigned to you in this date range.</p>";
  const bodyHtml = [
    `<p>Hi ${esc(opts.firstName)},</p>`,
    `<p>Here is your schedule for ${esc(rangeLabel)}:</p>`,
    list,
    `<p style="color:#888;font-size:12px">Questions? Reply to this email or text the office.</p>`,
  ].join("");
  return { subject, bodyHtml };
}

export function buildScheduleSms(opts: {
  firstName: string;
  from: string;
  to: string;
  lines: ScheduleLine[];
}): string {
  const rangeLabel =
    opts.from === opts.to
      ? formatScheduleDate(opts.from)
      : `${formatScheduleDate(opts.from)} - ${formatScheduleDate(opts.to)}`;
  if (opts.lines.length === 0) {
    return `Hi ${opts.firstName}, you have no events on the schedule for ${rangeLabel}.`;
  }
  const body = opts.lines.map((l) => formatLinePlain(l)).join("\n");
  // Keep SMS short; truncate gracefully if many gigs.
  const header = `Hi ${opts.firstName}, your schedule (${rangeLabel}):\n`;
  const full = header + body;
  if (full.length <= 1400) return full;
  return `${header}${body.slice(0, 1300)}…`;
}

export type OptOutLookup = {
  /** email lowercased → opted out of marketing (schedule is transactional; we still
      surface this only if you choose to skip — by default schedule email is sent). */
  emailOptedOut?: (email: string) => boolean;
  phoneOptedOut: (phone: string) => boolean;
};

/** Build the confirm-before-send preview for every assigned person in range.
    People with no assignments in range are omitted (nothing to send them).
    Skip reasons cover missing contact info and SMS STOP. */
export function buildScheduleSendPreview(opts: {
  employees: ScheduleEmployee[];
  lines: ScheduleLine[];
  from: string;
  to: string;
  phoneOptedOutIds?: Set<string>; // employee ids whose phone is on STOP
}): ScheduleRecipientPreview[] {
  const byEmp = new Map<string, ScheduleLine[]>();
  for (const line of opts.lines) {
    const arr = byEmp.get(line.employeeId) ?? [];
    arr.push(line);
    byEmp.set(line.employeeId, arr);
  }

  const out: ScheduleRecipientPreview[] = [];
  for (const emp of opts.employees) {
    if (!emp.is_active) continue;
    const lines = byEmp.get(emp.id) ?? [];
    if (lines.length === 0) continue;

    const name = displayName(emp);
    const firstName = emp.first_name || emp.stage_name || "there";
    const email = emp.email?.trim() || null;
    const phone = emp.phone?.trim() || null;
    const phoneStopped = opts.phoneOptedOutIds?.has(emp.id) ?? false;

    const willEmail = !!email;
    const willSms = !!phone && !phoneStopped;
    let skipReason: string | null = null;

    if (!willEmail && !willSms) {
      if (!email && !phone) skipReason = "No email or phone on file";
      else if (!email && phoneStopped) skipReason = "No email; phone is opted out (STOP)";
      else if (!email) skipReason = "No email on file";
      else if (phoneStopped) skipReason = "Phone opted out (STOP); no usable email";
      else skipReason = "Nothing to send";
    } else if (!willEmail && phoneStopped) {
      skipReason = "Email missing; text skipped (STOP)";
    } else if (!willEmail) {
      skipReason = "No email (text only)";
    } else if (!willSms && phoneStopped) {
      skipReason = "Text skipped (STOP)";
    } else if (!willSms) {
      skipReason = "No phone (email only)";
    }

    // If both channels work, clear soft skip notes so the UI stays clean.
    if (willEmail && willSms) skipReason = null;

    const emailMsg = buildScheduleEmail({ firstName, from: opts.from, to: opts.to, lines });
    const smsBody = buildScheduleSms({ firstName, from: opts.from, to: opts.to, lines });

    out.push({
      employeeId: emp.id,
      name,
      email,
      phone,
      willEmail,
      willSms,
      skipReason: willEmail || willSms ? skipReason : skipReason,
      lines,
      emailSubject: emailMsg.subject,
      emailBodyHtml: emailMsg.bodyHtml,
      smsBody,
    });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** People who will actually receive at least one channel. */
export function recipientsToSend(preview: ScheduleRecipientPreview[]): ScheduleRecipientPreview[] {
  return preview.filter((p) => p.willEmail || p.willSms);
}

export function groupLinesByEmployee(lines: ScheduleLine[]): Map<string, ScheduleLine[]> {
  const map = new Map<string, ScheduleLine[]>();
  for (const line of lines) {
    const arr = map.get(line.employeeId) ?? [];
    arr.push(line);
    map.set(line.employeeId, arr);
  }
  return map;
}
