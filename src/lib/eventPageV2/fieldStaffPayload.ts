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
  /** Only when the event is held at the client's address (classic FS page rule). */
  event_address: string | null;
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
export function gateFieldStaffClients(
  rows: FieldStaffClientRow[],
  opts: { useClientAddress?: boolean } = {},
): FieldStaffV2Client[] {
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
        event_address: opts.useClientAddress ? c.mailing_address ?? null : null,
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

type Named = { name: string } | null;

/** Loader output this builder reads (structural subset of FieldStaffEventData). */
export type FieldStaffLoaderData = {
  event: {
    name: string | null;
    event_number: number | null;
    event_date: string | null;
    setup_time: string | null;
    start_time: string | null;
    end_time: string | null;
    guest_count: number | null;
    demo_mode?: boolean | null;
    internal_notes: string | null;
    use_client_address: boolean | null;
    planning_seeded: boolean | null;
    custom_fields: Record<string, unknown> | null;
    package_description_override: string | null;
    status: { name: string; color: string; text_color: string } | null;
    client: FieldStaffClientContact | null;
    venue: {
      id?: string;
      name: string;
      address: string | null;
      city: string | null;
      state: string | null;
      zip: string | null;
      load_in_details: string | null;
      driving_notes: string | null;
      notes: string | null;
      contact_name: string | null;
      phone: string | null;
    } | null;
    venue_room: Named;
    event_type: Named;
    package: { name: string; description: string | null; included_hours: number | null } | null;
  };
  clients: FieldStaffClientRow[];
  staff: FieldStaffCrewRow[];
  addons: { id: string; name: string | null; description: string | null; quantity: number }[];
  vendors: { id: string; role: string; notes: string | null; vendor: { company_name: string; category: string | null } | null }[];
  equipment: {
    id: string;
    quantity: number;
    notes: string | null;
    packed: boolean;
    checked_out_at?: string | null;
    checked_in_at?: string | null;
    item: Named;
    system: (Named & { qr_code?: string | null }) | null;
  }[];
  notes: { id: string; body: string; kind: string | null; created_at: string }[];
  files: { id: string; name: string; url: string | null; created_at: string }[];
  planner: {
    sections: { id: string; title: string; notes: string | null; staffNotes: string | null }[];
    playlists: { id: string; title: string; songs: { id: string; title: string; artist: string | null }[] }[];
    doNotPlayText: string | null;
    doNotPlaySongs: { id: string; title: string; artist: string | null }[];
  } | null;
};

/**
 * Everything the v2 field-staff page renders, built with an explicit allow-list
 * so nothing new on the loader rows (wages, client PII, prices) leaks through.
 * `toPlain` turns rich-text catalog descriptions into plain text.
 */
export function buildFieldStaffV2Payload(
  data: FieldStaffLoaderData,
  viewerEmployeeId: string | null,
  toPlain: (html: string | null | undefined) => string = (s) => s ?? "",
) {
  const { event } = data;
  const clientRows: FieldStaffClientRow[] = data.clients.length
    ? data.clients
    : event.client
      ? [{ id: event.client.id, role: null, is_primary: true, client: event.client }]
      : [];
  const crew = gateFieldStaffCrew(data.staff, viewerEmployeeId);
  const viboLink = (event.custom_fields ?? {}).vibo_link;
  return {
    event: {
      name: event.name,
      event_number: event.event_number,
      event_date: event.event_date,
      setup_time: event.setup_time,
      start_time: event.start_time,
      end_time: event.end_time,
      guest_count: event.guest_count,
      demo_mode: event.demo_mode,
      internal_notes: event.internal_notes,
      status: event.status,
      venue: event.venue
        ? {
            name: event.venue.name,
            address: event.venue.address,
            city: event.venue.city,
            state: event.venue.state,
            zip: event.venue.zip,
            load_in_details: event.venue.load_in_details,
            driving_notes: event.venue.driving_notes,
            notes: event.venue.notes,
            contact_name: event.venue.contact_name,
            phone: event.venue.phone,
          }
        : null,
      venue_room: event.venue_room ? { name: event.venue_room.name } : null,
      event_type: event.event_type ? { name: event.event_type.name } : null,
      package_name: event.package?.name ?? null,
      package_hours: event.package?.included_hours ?? null,
      package_description: toPlain(event.package_description_override ?? event.package?.description) || null,
      use_client_address: !!event.use_client_address,
      vibo_link: !event.planning_seeded && typeof viboLink === "string" && viboLink ? viboLink : null,
    },
    clients: gateFieldStaffClients(clientRows, { useClientAddress: !!event.use_client_address }),
    crew,
    mine: crew.filter((s) => !!viewerEmployeeId && s.employee_id === viewerEmployeeId),
    planning: data.planner
      ? {
          sections: data.planner.sections.map((s) => ({ id: s.id, title: s.title, notes: s.notes, staffNotes: s.staffNotes })),
          playlists: data.planner.playlists,
          doNotPlayText: data.planner.doNotPlayText,
          doNotPlaySongs: data.planner.doNotPlaySongs,
        }
      : null,
    notes: data.notes
      .filter((n) => n.kind !== "logistics")
      .map((n) => ({ id: n.id, body: n.body, created_at: n.created_at })),
    logisticsNotes: data.notes.filter((n) => n.kind === "logistics").map((n) => ({ id: n.id, body: n.body })),
    timelineFiles: data.files.map((f) => ({ id: f.id, name: f.name, url: f.url, created_at: f.created_at })),
    addons: data.addons.map((a) => ({
      id: a.id,
      name: a.name,
      quantity: a.quantity,
      description: toPlain(a.description) || null,
    })),
    vendors: data.vendors.map((v) => ({
      id: v.id,
      role: v.role,
      notes: v.notes,
      company_name: v.vendor?.company_name ?? null,
      category: v.vendor?.category ?? null,
    })),
    gear: data.equipment.map((r) => ({
      id: r.id,
      quantity: r.quantity,
      notes: r.notes,
      packed: r.packed,
      checked_out_at: r.checked_out_at ?? null,
      checked_in_at: r.checked_in_at ?? null,
      label: r.system?.name ?? r.item?.name ?? "Gear",
      qr_code: r.system?.qr_code ?? null,
    })),
  };
}
