/* Load data for the public post-booking planning page (/start/<token>). */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientStoreDevice } from "@/lib/clientAppStores";
import { DEFAULT_JOURNEY, type JourneyType } from "@/lib/eventJourney";

/** Postgres uuid text shape (events.pay_token). Rejects junk before any DB / join work. */
const PAY_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPayToken(token: string): boolean {
  return PAY_TOKEN_RE.test(token.trim());
}

export type StartPlanningDeps = {
  createAdminClient: () => SupabaseClient;
  headers: () => Promise<{ get(name: string): string | null }>;
  joinLinkTagValues: (eventId: string) => Promise<{ host: string; guest: string } | null>;
  loadEventJourney: (supabase: SupabaseClient, journeyTypeId: string | null | undefined) => Promise<JourneyType>;
  detectDevice: (hdrs: { get(name: string): string | null }) => ClientStoreDevice;
};

export type StartPlanningResult =
  | { status: "invalid" }
  | {
      status: "ok";
      token: string;
      firstName: string;
      heading: string;
      body: string | null;
      intro: string | null;
      showMeeting: boolean;
      calendarEmbed: string | null;
      hostLink: string;
      device: ClientStoreDevice;
    };

export async function loadStartPlanning(token: string, deps: StartPlanningDeps): Promise<StartPlanningResult> {
  const raw = (token ?? "").toString();
  if (!raw || !isPayToken(raw)) return { status: "invalid" };

  const supabase = deps.createAdminClient();
  const [{ data: event }, { data: js }, hdrs] = await Promise.all([
    supabase
      .from("events")
      .select("id, name, journey_type_id, client:clients(first_name)")
      .eq("pay_token", raw)
      .maybeSingle(),
    supabase.from("journey_settings").select("vibo_intro").eq("id", true).maybeSingle(),
    deps.headers(),
  ]);

  if (!event) return { status: "invalid" };

  const journey = await deps.loadEventJourney(supabase, event.journey_type_id as string | null);
  const first = (event.client as { first_name?: string } | null)?.first_name ?? "there";
  const intro = ((js ?? {}) as { vibo_intro?: string | null }).vibo_intro?.trim() || null;
  const showMeeting = journey.step_book_meeting && !!journey.calendar_embed;
  const heading = journey.final_page_heading || DEFAULT_JOURNEY.final_page_heading || "Let's start planning";
  const device = deps.detectDevice(hdrs);

  const links = await deps.joinLinkTagValues(event.id as string);
  const hostLink = (links?.host ?? "").trim();

  return {
    status: "ok",
    token: raw,
    firstName: first,
    heading: heading || "Let's start planning",
    body: journey.final_page_body,
    intro,
    showMeeting: !!showMeeting,
    calendarEmbed: (journey.calendar_embed as string | null) ?? null,
    hostLink,
    device,
  };
}
