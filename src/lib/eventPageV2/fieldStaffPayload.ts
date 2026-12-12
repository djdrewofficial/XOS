/**
 * Field-staff v2 payload gating (Phase 9).
 *
 * With event_page_v2 on, field staff get a read-only v2 view. The loader must
 * not hand them money, other staff pay, or client contact beyond what the
 * classic field-staff page already allows (first names + day-of phone/email).
 */

export type FieldStaffClientContact = {
  id: string;
  first_name: string;
  last_name: string;
  cell_phone: string | null;
  email: string | null;
  organization?: string | null;
  mailing_address?: string | null;
};

export type FieldStaffClientRow = {
  id: string;
  role: string | null;
  is_primary: boolean;
  client: FieldStaffClientContact | null;
};

export type FieldStaffCrewRow = {
  id: string;
  employee_id: string | null;
  role: string | null;
  first_name: string | null;
  last_name: string | null;
  stage_name: string | null;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  flat_wage: number | null;
  hourly_rate_override?: number | null;
  pay_type?: string | null;
};

/** Public shape the v2 field-staff UI may receive for a client. */
export type FieldStaffV2Client = {
  id: string;
  role: string | null;
  is_primary: boolean;
  first_name: string;
  /** Day-of contact only (same fields the classic FS page shows for calling/texting). */
  cell_phone: string | null;
  email: string | null;
};

/** Public crew row: stage names, no wages except the viewer's own. */
export type FieldStaffV2Crew = {
  id: string;
  employee_id: string | null;
  role: string | null;
  display_name: string;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  /** Own wage only; always null for everyone else. */
  own_flat_wage: number | null;
  own_hourly_rate: number | null;
  own_pay_type: string | null;
};

const MONEY_KEYS = [
  "flat_wage",
  "hourly_rate_override",
  "pay_type",
  "amount",
  "price",
  "balance",
  "total",
  "fee",
  "deposit",
] as const;

/** Strip money-ish keys from a plain object (defensive; views should already omit them). */
export function stripMoneyFields<T extends Record<string, unknown>>(row: T): T {
  const out = { ...row };
  for (const k of MONEY_KEYS) {
    if (k in out) delete out[k];
  }
  return out;
}

/**
 * Clients for the v2 field-staff Overview: first name + day-of contact.
 * Drops last name, organization, and mailing address from the payload.
 */
export function gateFieldStaffClients(rows: FieldStaffClientRow[]): FieldStaffV2Client[] {
  return rows
    .map((ec) => {
      const c = ec.client;
      if (!c) return null;
      return {
        id: ec.id,
        role: ec.role,
        is_primary: ec.is_primary,
        first_name: c.first_name || "Client",
        cell_phone: c.cell_phone ?? null,
        email: c.email ?? null,
      };
    })
    .filter((x): x is FieldStaffV2Client => x != null);
}

/**
 * Crew list for field staff: stage name preferred, own wage only for viewerEmployeeId.
 */
export function gateFieldStaffCrew(
  rows: FieldStaffCrewRow[],
  viewerEmployeeId: string | null,
): FieldStaffV2Crew[] {
  return rows.map((s) => {
    const isSelf = !!viewerEmployeeId && s.employee_id === viewerEmployeeId;
    const display =
      (s.stage_name && s.stage_name.trim()) ||
      `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim() ||
      "Staff";
    return {
      id: s.id,
      employee_id: s.employee_id,
      role: s.role,
      display_name: display,
      start_time: s.start_time,
      end_time: s.end_time,
      notes: isSelf ? s.notes : null,
      own_flat_wage: isSelf ? s.flat_wage : null,
      own_hourly_rate: isSelf ? s.hourly_rate_override ?? null : null,
      own_pay_type: isSelf ? s.pay_type ?? null : null,
    };
  });
}

/** True when a payload object still carries restricted money or full client PII. */
export function payloadHasRestrictedFieldStaffData(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > 6 || v == null) return false;
    if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
    if (typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      if (MONEY_KEYS.includes(k as (typeof MONEY_KEYS)[number]) && o[k] != null) {
        // own wage fields use own_* names; bare flat_wage on a shared list is restricted
        if (k === "flat_wage" || k === "hourly_rate_override" || k === "pay_type") {
          // allowed only when sibling marks ownership — treat bare keys as restricted
          return true;
        }
        if (["amount", "price", "balance", "total", "fee", "deposit"].includes(k)) return true;
      }
      if (k === "last_name" || k === "mailing_address" || k === "organization") {
        // client PII beyond first name / day-of contact
        if (o[k] != null && o[k] !== "") return true;
      }
      if (walk(o[k], depth + 1)) return true;
    }
    return false;
  };
  return walk(payload, 0);
}
