/* Pure helpers for the field-staff My Hours hub: status labels, punch hours,
   and grouping rows into calendar months (or arbitrary period keys). */

import { bcp47, type AppLocale } from "@/lib/locale";

const STATUS_LABELS: Record<string, { en: string; es: string }> = {
  declined: { en: "Declined", es: "Rechazado" },
  submitted: { en: "Submitted", es: "Enviado" },
  pending: { en: "Pending", es: "Pendiente" },
  approved: { en: "Approved", es: "Aprobado" },
  paid: { en: "Paid", es: "Pagado" },
  locked: { en: "Locked", es: "Bloqueado" },
  open: { en: "Open", es: "Abierto" },
  partial: { en: "Partial", es: "Parcial" },
};

export type PunchPairInput = {
  punch_type: string;
  punched_at: string;
  deleted_at?: string | null;
};

export type PeriodBucket<T> = {
  key: string;
  label: string;
  start: string;
  end: string;
  items: T[];
  totalHours: number;
};

/** Staff-facing status copy. TCR uses denied; reimbursements use declined — both
    show as "Declined". */
export function formatStatusLabel(
  status: string | null | undefined,
  locale: AppLocale | string = "en",
): string {
  const lang = locale === "es" ? "es" : "en";
  const s = (status ?? "").toLowerCase();
  if (s === "denied" || s === "declined") return STATUS_LABELS.declined[lang];
  if (s === "pending") return STATUS_LABELS.pending[lang];
  if (s === "submitted") return STATUS_LABELS.submitted[lang];
  if (s === "approved") return STATUS_LABELS.approved[lang];
  if (s === "paid") return STATUS_LABELS.paid[lang];
  if (s === "locked") return STATUS_LABELS.locked[lang];
  if (s === "open") return STATUS_LABELS.open[lang];
  if (s === "partial") return STATUS_LABELS.partial[lang];
  if (!s) return "—";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Simple sum of in→out pairs (no OT, travel, or rounding). Soft-deleted punches
    are ignored when deleted_at is set. */
export function hoursFromPunchPairs(punches: PunchPairInput[]): number {
  const live = punches
    .filter((p) => !p.deleted_at)
    .slice()
    .sort((a, b) => {
      const t = a.punched_at.localeCompare(b.punched_at);
      if (t !== 0) return t;
      if (a.punch_type === "in" && b.punch_type !== "in") return -1;
      if (b.punch_type === "in" && a.punch_type !== "in") return 1;
      return 0;
    });

  let totalMs = 0;
  let openAt: string | null = null;
  for (const p of live) {
    if (p.punch_type === "in") {
      openAt = p.punched_at;
    } else if (p.punch_type === "out" && openAt) {
      const ms = new Date(p.punched_at).getTime() - new Date(openAt).getTime();
      if (ms > 0) totalMs += ms;
      openAt = null;
    }
  }
  return Math.round((totalMs / 3_600_000) * 10000) / 10000;
}

/** YYYY-MM key for a Date or ISO timestamp/date string (America/New_York calendar). */
export function monthKeyFromInstant(isoOrDate: string, timeZone = "America/New_York"): string {
  const d = isoOrDate.length <= 10 ? new Date(`${isoOrDate}T12:00:00Z`) : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "unknown";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value ?? "0000";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${y}-${m}`;
}

export function monthLabel(key: string, locale: AppLocale | string = "en"): string {
  const [y, m] = key.split("-");
  if (!y || !m) return key;
  const d = new Date(Date.UTC(Number(y), Number(m) - 1, 1));
  return d.toLocaleDateString(bcp47(locale), { month: "long", year: "numeric", timeZone: "UTC" });
}

export function monthBounds(key: string): { start: string; end: string } {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return { start: key, end: key };
  const start = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { start, end };
}

export type HoursRow = {
  id: string;
  kind: "event" | "shift";
  label: string;
  dateKey: string;
  hours: number;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  status: string | null;
  eventStaffId: string | null;
  staffShiftId: string | null;
};

/** Group hours rows by calendar month (newest first). */
export function groupHoursByMonth(
  rows: HoursRow[],
  timeZone = "America/New_York",
  locale: AppLocale | string = "en",
): PeriodBucket<HoursRow>[] {
  const map = new Map<string, HoursRow[]>();
  for (const row of rows) {
    const key = monthKeyFromInstant(row.dateKey, timeZone);
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, items]) => {
      const bounds = monthBounds(key);
      return {
        key,
        label: monthLabel(key, locale),
        start: bounds.start,
        end: bounds.end,
        items: items.slice().sort((a, b) => b.dateKey.localeCompare(a.dateKey)),
        totalHours: Math.round(items.reduce((s, r) => s + r.hours, 0) * 10000) / 10000,
      };
    });
}
