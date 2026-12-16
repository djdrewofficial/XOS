import type { Metadata } from "next";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import StoreDownload from "@/components/StoreDownload";
import PartnerInvite from "@/components/PartnerInvite";
import RawEmbed from "@/components/RawEmbed";
import { loadEventJourney } from "@/lib/eventJourney";
import { detectClientStoreDeviceFromHeaders } from "@/lib/clientAppStores";
import { joinLinkTagValues } from "@/lib/eventAccessServer";

/* PUBLIC post-booking planning page. Sends the couple into the Xpress DJs App
   with store buttons, their host join link, a plan-on-the-web option, and an
   optional partner invite (guest join link). Legacy planning URLs permanently
   redirect here (see the sibling redirect route under the old path). */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <main className="public-page flex min-h-screen items-center justify-center bg-zinc-100 p-4 dark:bg-zinc-950">
      <div className={`w-full ${wide ? "max-w-xl" : "max-w-md"} rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-zinc-900 sm:p-8`}>
        <div className="mb-5 flex justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-light.png" alt="Xpress Entertainment" className="h-10 dark:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-dark.png" alt="Xpress Entertainment" className="hidden h-10 dark:block" />
        </div>
        {children}
      </div>
    </main>
  );
}

export default async function StartPlanningPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = createAdminClient();
  const [{ data: event }, { data: js }, hdrs] = await Promise.all([
    supabase.from("events").select("id, name, journey_type_id, client:clients(first_name)").eq("pay_token", token).maybeSingle(),
    supabase.from("journey_settings").select("vibo_intro").eq("id", true).maybeSingle(),
    headers(),
  ]);

  if (!event) {
    return (
      <Shell>
        <h1 className="text-center text-sm font-normal text-zinc-600 dark:text-zinc-400">
          This link isn&apos;t valid. Please reach out to us for an updated one.
        </h1>
      </Shell>
    );
  }

  const journey = await loadEventJourney(supabase, event.journey_type_id);
  const first = (event.client as { first_name?: string } | null)?.first_name ?? "there";
  const intro = ((js ?? {}) as { vibo_intro?: string | null }).vibo_intro?.trim() || null;
  const showMeeting = journey.step_book_meeting && !!journey.calendar_embed;
  const heading = journey.final_page_heading || "Let's start planning";
  const device = detectClientStoreDeviceFromHeaders(hdrs);

  // ensureJoinLinks (via joinLinkTagValues) creates host/guest links if missing.
  const links = await joinLinkTagValues(event.id);
  const hostLink = (links?.host ?? "").trim();

  return (
    <Shell wide={showMeeting}>
      <div className="mb-4 text-center">
        <h1 className="text-xl font-extrabold text-zinc-900 dark:text-white">
          {heading}, {first}!
        </h1>
        {journey.final_page_body && (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{journey.final_page_body}</p>
        )}
      </div>

      {/* Venue-partner order: book the onboarding meeting FIRST, then download
          the app. Direct journeys skip the step labels and the meeting block. */}
      {showMeeting && (
        <div className="mb-6">
          <p className="mb-1 text-center text-[11px] font-bold uppercase tracking-wide text-brand dark:text-brand-lighter">
            Step 1 · Book your onboarding
          </p>
          <h2 className="mb-1 text-center text-base font-bold text-zinc-900 dark:text-white">
            Book your Exclusive Venue Onboarding
          </h2>
          <p className="mb-3 text-center text-xs text-zinc-500">
            Pick a time that works for you. This is where we plan the details together.
          </p>
          <RawEmbed html={journey.calendar_embed as string} />
        </div>
      )}

      {showMeeting && (
        <div className="mb-3 border-t border-zinc-200 pt-5 text-center dark:border-white/10">
          <p className="text-[11px] font-bold uppercase tracking-wide text-brand dark:text-brand-lighter">
            Step 2 · Download the Xpress DJs App &amp; log in
          </p>
          <p className="mt-1 text-xs text-zinc-500">Sign in with the login details we just emailed you.</p>
        </div>
      )}

      {intro && <p className="mb-4 text-center text-sm text-zinc-600 dark:text-zinc-300">{intro}</p>}

      {!showMeeting && (
        <p className="mb-4 text-center text-sm text-zinc-600 dark:text-zinc-300">
          Plan your music and timeline in the Xpress DJs App.
        </p>
      )}

      <div className="space-y-3">
        <StoreDownload device={device} />

        {hostLink ? (
          <>
            <a
              href={hostLink}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full rounded-xl border-2 border-brand px-4 py-3 text-center text-sm font-bold text-brand transition-colors hover:bg-brand/5 dark:text-brand-lighter"
            >
              Open your event in the app →
            </a>
            <a
              href="/portal"
              className="block w-full rounded-xl border border-zinc-300 px-4 py-3 text-center text-sm font-semibold text-zinc-700 transition-colors hover:border-brand hover:text-brand dark:border-white/15 dark:text-zinc-300"
            >
              Plan on the web
            </a>
            <div className="pt-1">
              <PartnerInvite token={token} />
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-4 text-center dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-sm font-bold text-zinc-800 dark:text-zinc-100">
              You&apos;re booked. Your planning app link is on the way by email.
            </div>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Download the Xpress DJs App above so you&apos;re ready, and reply to us any time if you&apos;d like the
              link sooner.
            </p>
            <a
              href="/portal"
              className="mt-3 inline-block text-xs font-semibold text-brand underline dark:text-brand-lighter"
            >
              Plan on the web
            </a>
          </div>
        )}
      </div>

      {hostLink && (
        <p className="mt-5 text-center text-[11px] text-zinc-400">
          Planning together makes it perfect. Invite your partner, planner, or anyone helping with the day.
        </p>
      )}
    </Shell>
  );
}
