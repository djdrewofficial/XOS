/**
 * Events list search: one box over event name, event number, primary client
 * (full name or email), and venue name. The SQL path and the in-memory path
 * implement the same rule so chip counts agree across views.
 */

/** Client / venue id lists interpolated into one URL are capped to keep it short. */
export const SEARCH_CLIENT_ID_CAP = 200;
export const SEARCH_VENUE_ID_CAP = 100;

export type SearchableEvent = {
  name: string | null;
  event_number: number | null;
  client: { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
  venue: { name?: string | null } | null;
};

export function eventNumberFromSearch(q: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(q.trim());
  return m ? Number(m[1]) : null;
}

export function clientMatchesSearch(
  client: { first_name?: string | null; last_name?: string | null; email?: string | null } | null,
  q: string,
): boolean {
  if (!client) return false;
  const needle = q.toLowerCase();
  const full = `${client.first_name ?? ""} ${client.last_name ?? ""}`.trim().toLowerCase();
  return full.includes(needle) || (client.email ?? "").toLowerCase().includes(needle);
}

export function eventMatchesSearch(e: SearchableEvent, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  if ((e.name ?? "").toLowerCase().includes(needle)) return true;
  const num = eventNumberFromSearch(q);
  if (num != null && e.event_number === num) return true;
  if (clientMatchesSearch(e.client, q)) return true;
  return (e.venue?.name ?? "").toLowerCase().includes(needle);
}

/**
 * Candidate-client filter for the clients table: any client whose "first last"
 * contains q has q's first word inside its first or last name, so this ILIKE
 * pre-filter never misses one; clientMatchesSearch() then narrows exactly.
 * `q` must already be sanitized (sanitizeSearch).
 */
export function clientCandidateOrFilter(q: string): string {
  const first = q.split(" ")[0] || q;
  return `first_name.ilike.%${first}%,last_name.ilike.%${first}%,email.ilike.%${q}%`;
}

/** PostgREST `or` clause for events. `q` must already be sanitized. */
export function eventSearchOrFilter(
  q: string,
  ids: { clientIds: string[]; venueIds: string[] },
): string {
  const parts = [`name.ilike.%${q}%`];
  const num = eventNumberFromSearch(q);
  if (num != null) parts.push(`event_number.eq.${num}`);
  if (ids.clientIds.length) parts.push(`client_id.in.(${ids.clientIds.join(",")})`);
  if (ids.venueIds.length) parts.push(`venue_id.in.(${ids.venueIds.join(",")})`);
  return parts.join(",");
}
