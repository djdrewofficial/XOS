import { redirect, notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe, moduleAccess } from "@/lib/auth";
import { syncEventSections } from "@/lib/spotifySync";
import { loadEventAccount, loadClientMessages } from "@/lib/eventAccount";
import SocialPrompt, { type SocialState } from "@/components/SocialPrompt";
import {
  ensureEventPlanning,
  loadEventPlanning,
  loadEventPeople,
  loadEventVendors,
  resolveEventRole,
} from "@/lib/planning";
import Planner from "@/components/planner/Planner";
import SpotifyExport from "@/components/SpotifyExport";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { getSpotifyConnection } from "@/lib/spotifyAuth";
import { staffDisplayName } from "@/lib/staffDisplayName";
import { isDjRole } from "@/lib/serviceBoxes/groupBoxes";

export const dynamic = "force-dynamic";

/* The client experience planner — the in-house Vibo. Hosts (clients on the
   event) get the full experience; invited Guests only answer the questions staff
   flagged guest_enabled; staff can preview/edit everything. */
export default async function PlannerPage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me) redirect("/login");

  const role = await resolveEventRole(supabase, me.userId, me.accountType, eventId);
  if (!role) notFound();

  // Guests cannot select the events row (prices, pay links, notes). They read
  // event_guest_card. Before that view exists, the events select still works.
  type EventRow = {
    id: string;
    name: string | null;
    event_date: string | null;
    event_type_id: string | null;
    cover_photo_url: string | null;
    demo_mode?: boolean | null;
  };
  let event: EventRow | null = null;
  if (role === "guest") {
    const card = await supabase
      .from("event_guest_card")
      .select("id, name, event_date, event_type_id, cover_photo_url, demo_mode")
      .eq("id", eventId)
      .maybeSingle();
    event = card.data;
    if (!event && card.error) {
      const legacy = await supabase
        .from("events")
        .select("id, name, event_date, event_type_id, cover_photo_url, demo_mode")
        .eq("id", eventId)
        .maybeSingle();
      event = legacy.data;
    }
  } else {
    const full = await supabase
      .from("events")
      .select("id, name, event_date, event_type_id, cover_photo_url, demo_mode")
      .eq("id", eventId)
      .maybeSingle();
    event = full.data;
  }
  if (!event) notFound();

  // Venue label for the sidebar. Guests only read venue_name from the guest
  // card (already allowed). Hosts/staff use the normal venue join.
  let venueLabel: string | null = null;
  if (role === "guest") {
    const { data: guestVenue } = await supabase
      .from("event_guest_card")
      .select("venue_name")
      .eq("id", eventId)
      .maybeSingle();
    venueLabel = (guestVenue?.venue_name as string | null | undefined)?.trim() || null;
  } else {
    const { data: venueRow } = await createAdminClient()
      .from("events")
      .select("venue:venues(name, city)")
      .eq("id", eventId)
      .maybeSingle();
    const venue = venueRow?.venue as { name?: string | null; city?: string | null } | null;
    venueLabel = venue?.city?.trim() || venue?.name?.trim() || null;
  }

  // Lead DJ / DJ for the concierge card (client-facing stage name). Guests do
  // not get staff roster lookups.
  let leadDjName: string | null = null;
  if (role !== "guest") {
    const { data: staffRows } = await createAdminClient()
      .from("event_staff")
      .select("role, employee:employees!event_staff_employee_id_fkey(first_name, last_name, stage_name)")
      .eq("event_id", eventId);
    const djRows = (staffRows ?? []).filter((r) => isDjRole(r.role as string | null));
    const lead =
      djRows.find((r) => /lead/i.test(String(r.role ?? ""))) ??
      djRows[0] ??
      null;
    const emp = lead?.employee as
      | { first_name?: string | null; last_name?: string | null; stage_name?: string | null }
      | { first_name?: string | null; last_name?: string | null; stage_name?: string | null }[]
      | null
      | undefined;
    const person = Array.isArray(emp) ? emp[0] : emp;
    if (person) leadDjName = staffDisplayName(person);
  }

  // Seed sections from the matching template on first open (admin client).
  await ensureEventPlanning(eventId, event.event_type_id);

  // Pull fresh songs for any live-synced sections (throttled; best-effort).
  try {
    await syncEventSections(createAdminClient(), eventId);
  } catch {
    /* a Spotify hiccup must never block the planner */
  }

  const planning = await loadEventPlanning(supabase, eventId, me.userId, role);
  const people = role === "guest" ? { hosts: [], guests: [] } : await loadEventPeople(supabase, eventId);
  const vendors = role === "guest" ? [] : await loadEventVendors(supabase, eventId);
  // "My Event" tab data — financials + sent emails/texts (admin read, role-gated).
  const admin2 = createAdminClient();
  const account = role === "guest" ? null : await loadEventAccount(admin2, eventId, role);
  const messages = role === "guest" ? { emails: [], texts: [] } : await loadClientMessages(admin2, eventId);
  // Social-handle prompt (stamps first sign-in; only fires for clients/guests 24h+ in).
  const { data: socialRows } = await supabase.rpc("social_prompt_state");
  const socialState = ((socialRows as SocialState[] | null) ?? [])[0] ?? null;

  // Staff-only floating "Export to Spotify" button (this staffer's connection +
  // the event's timeline sections with song counts).
  let spotifyExportEl: React.ReactNode = null;
  if (role === "staff") {
    const conn = await getSpotifyConnection(me.userId);
    const { data: secs } = await supabase
      .from("planning_sections")
      .select("id, title, planning_songs(count)")
      .eq("event_id", eventId)
      .eq("section_type", "timeline")
      .order("sort_order");
    const spotifySections = (secs ?? []).map((s) => ({
      id: s.id as string,
      title: (s.title as string) ?? "Moment",
      songCount: (s.planning_songs as { count: number }[] | null)?.[0]?.count ?? 0,
    }));
    spotifyExportEl = (
      <SpotifyExport
        eventId={eventId}
        connected={conn.connected}
        canWrite={conn.canWrite}
        displayName={conn.displayName}
        sections={spotifySections}
        variant="fab"
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#f6f2ff]">
      {event.demo_mode && (
        <div className="px-4 pt-4 md:px-6">
          <DemoModeBanner audience={role === "staff" ? "staff" : "client"} bilingual={role !== "staff"} />
        </div>
      )}

      <Planner
        eventId={eventId}
        eventName={event.name || "Your Event"}
        eventDate={event.event_date}
        coverPhotoUrl={event.cover_photo_url}
        venueLabel={venueLabel}
        leadDjName={leadDjName}
        planning={planning}
        people={people}
        vendors={vendors}
        role={role}
        account={account}
        messages={messages}
        paypalClientId={process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID ?? null}
        staffCanEdit={role !== "staff" || (await moduleAccess("events", supabase)) === "edit"}
        demoMode={Boolean(event.demo_mode)}
      />
      <SocialPrompt state={socialState} />
      {spotifyExportEl}
    </div>
  );
}
