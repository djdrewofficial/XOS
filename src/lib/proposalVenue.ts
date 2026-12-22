/** Pure helpers for the public proposal confirm flow (audit B1).
 *
 * Couple-provided venue details must never rewrite a shared venues directory
 * row (e.g. Villa Toscana Miami linked to many weddings). When the event
 * already has a venue_id we store corrections on the event; when it has none
 * we create a new one-time venue and attach it. */

export type ProposalVenueFields = {
  name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  google_place_id: string | null;
};

export type ProposalVenuePlan =
  | { kind: "none" }
  | { kind: "create_one_time"; venue: ProposalVenueFields }
  | { kind: "store_on_event"; fields: ProposalVenueFields };

/** Decide how to persist couple-submitted venue fields. Never returns an
 *  update against an existing venues.id. */
export function planProposalVenueWrite(input: {
  eventVenueId: string | null | undefined;
  submitted: ProposalVenueFields | null;
}): ProposalVenuePlan {
  if (!input.submitted) return { kind: "none" };
  const name = (input.submitted.name ?? "").trim();
  if (!name && !input.eventVenueId) return { kind: "none" };

  const fields: ProposalVenueFields = {
    name: name || null,
    address: cleanNull(input.submitted.address),
    city: cleanNull(input.submitted.city),
    state: cleanNull(input.submitted.state),
    zip: cleanNull(input.submitted.zip),
    lat: Number.isFinite(input.submitted.lat as number) ? (input.submitted.lat as number) : null,
    lng: Number.isFinite(input.submitted.lng as number) ? (input.submitted.lng as number) : null,
    google_place_id: cleanNull(input.submitted.google_place_id),
  };

  if (input.eventVenueId) {
    // Shared directory row stays untouched — corrections live on the event.
    return { kind: "store_on_event", fields };
  }
  if (!fields.name) return { kind: "none" };
  return { kind: "create_one_time", venue: fields };
}

/** Event-column payload for store_on_event (client_venue_*). */
export function clientVenueEventPatch(fields: ProposalVenueFields): Record<string, unknown> {
  return {
    client_venue_name: fields.name,
    client_venue_address: fields.address,
    client_venue_city: fields.city,
    client_venue_state: fields.state,
    client_venue_zip: fields.zip,
    client_venue_lat: fields.lat,
    client_venue_lng: fields.lng,
    client_venue_place_id: fields.google_place_id,
  };
}

/** One-time venues insert payload (directory stays free of shared pollution). */
export function oneTimeVenueInsert(fields: ProposalVenueFields): Record<string, unknown> {
  const row: Record<string, unknown> = {
    name: fields.name ?? "",
    address: fields.address,
    is_one_time: true,
  };
  if (fields.google_place_id) {
    row.city = fields.city;
    row.state = fields.state;
    row.zip = fields.zip;
    row.lat = fields.lat;
    row.lng = fields.lng;
    row.google_place_id = fields.google_place_id;
  }
  return row;
}

/** Prefer couple-provided venue text over the directory row for client-facing
 *  copy, while keeping directory setup_fee (partner pricing) intact. */
export function overlayClientVenue<T extends {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  setup_fee?: number;
} | null>(
  directory: T,
  client: {
    client_venue_name?: string | null;
    client_venue_address?: string | null;
    client_venue_city?: string | null;
    client_venue_state?: string | null;
  } | null | undefined,
): T {
  const name = client?.client_venue_name?.trim();
  if (!name) return directory;
  const base = (directory ?? { name: "", address: null, city: null, state: null, setup_fee: 0 }) as NonNullable<T>;
  return {
    ...base,
    name,
    address: client?.client_venue_address ?? base.address ?? null,
    city: client?.client_venue_city ?? base.city ?? null,
    state: client?.client_venue_state ?? base.state ?? null,
  } as T;
}

/** Gates that must pass before any proposal confirm writes. */
export type ProposalConfirmGate =
  | { ok: true }
  | { ok: false; reason: "signed" | "unpriced" | "invalid" };

export function proposalConfirmGate(input: {
  eventFound: boolean;
  alreadySigned: boolean;
  /** Payment journeys need a priced quote; no-payment / venue-partner are exempt. */
  takesPayment: boolean;
  total: number;
}): ProposalConfirmGate {
  if (!input.eventFound) return { ok: false, reason: "invalid" };
  if (input.alreadySigned) return { ok: false, reason: "signed" };
  if (input.takesPayment && input.total <= 0) return { ok: false, reason: "unpriced" };
  return { ok: true };
}

function cleanNull(v: string | null | undefined): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}
