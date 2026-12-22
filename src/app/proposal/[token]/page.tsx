import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadEventBundle } from "@/lib/documentRender";
import { quoteSummaryHtml } from "@/lib/signing";
import { resolveJourney, officePlan, type BillingTerms } from "@/lib/journeyConfig";
import { loadEventJourney } from "@/lib/eventJourney";
import { buildScheduleRows } from "@/lib/paymentSchedule";
import ProposalForm from "@/components/ProposalForm";
import { loadEventPartyLayout } from "@/lib/loadContractHolder";
import { buildProposalPartyView } from "@/lib/proposalPartyView";

/* PUBLIC confirm-&-choose-plan page. The quote email's "Review & Sign" button
   lands the couple here: they confirm/edit their details, pick a payment plan
   (and opt into autopay), then we generate the contract and send them to sign.
   Greeting + Your Info use the contract holder (Partner 1), not the primary
   client — planners show in a separate Planner block. */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="public-page flex min-h-screen items-center justify-center bg-zinc-100 p-4 dark:bg-zinc-950">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-zinc-900 sm:p-8">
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

export default async function ProposalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const { error: errorCode } = await searchParams;
  // A failed confirm redirects back here with ?error=… — surface it so the client
  // isn't silently bounced to the same form with no explanation.
  const errorMessage =
    errorCode === "gen"
      ? "We hit a snag generating your agreement. Please try again below — if it keeps happening, reply to our email or text us and we'll finish getting you booked."
      : errorCode === "notemplate"
        ? "Your booking agreement isn't quite set up on our end yet. Please reply to our email or text us and we'll get this finished for you right away."
        : errorCode === "invalid"
          ? "Something went wrong with that link. Please reach out and we'll send you a fresh one."
          : errorCode === "unpriced"
            ? "Your quote is still being finalized. We'll send your agreement as soon as pricing is ready."
            : errorCode === "save"
              ? "We couldn't save your details just now. Please try again — if it keeps happening, reply to our email or text us."
              : null;
  const supabase = createAdminClient();

  const { data: event } = await supabase
    .from("events")
    .select(
      "id, client_id, event_date, setup_time, start_time, end_time, deposit_value, venue_id, package_id, event_type_id, billing_terms, billing_terms_count, journey_type_id, client_venue_name, client_venue_address"
    )
    .eq("pay_token", token)
    .maybeSingle();

  if (!event) {
    return (
      <Shell>
        <h1 className="text-center text-sm font-normal text-zinc-600 dark:text-zinc-400">
          This link isn&apos;t valid. Please reach out to us for an updated one.
        </h1>
      </Shell>
    );
  }

  const journeyType = await loadEventJourney(supabase, event.journey_type_id);

  // already signed? skip ahead — to payment on a normal journey, or straight to
  // the final app/onboarding page on a no-payment venue-partner journey.
  const { data: signedDoc } = await supabase
    .from("documents")
    .select("id")
    .eq("event_id", event.id)
    .eq("doc_type", "contract")
    .not("signed_at", "is", null)
    .limit(1)
    .maybeSingle();
  if (signedDoc) redirect(journeyType.step_payment ? `/welcome/${token}` : `/start/${token}`);

  const [bundle, party, venueRes, pkgRes, typeRes, jsRes] = await Promise.all([
    loadEventBundle(supabase, event.id),
    loadEventPartyLayout(supabase, event.id),
    event.venue_id
      ? supabase.from("venues").select("name, address").eq("id", event.venue_id).maybeSingle()
      : Promise.resolve({ data: null }),
    event.package_id
      ? supabase.from("packages").select("allowed_splits, payment_terms, payment_terms_days").eq("id", event.package_id).maybeSingle()
      : Promise.resolve({ data: null }),
    event.event_type_id
      ? supabase
          .from("event_types")
          .select("proposal_doc_template_id, proposal_layout, payment_chooser")
          .eq("id", event.event_type_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("journey_settings")
      .select("proposal_doc_template_id, proposal_layout, payment_chooser")
      .eq("id", true)
      .maybeSingle(),
  ]);

  // (1) greeting (2) Prepared for (3) Your Info — all from contract holder.
  const view = buildProposalPartyView({
    members: party.members,
    eventClientId: (event.client_id as string | null) ?? null,
  });

  const directoryVenue = (venueRes.data ?? null) as { name?: string | null; address?: string | null } | null;
  // Prefer couple-stored corrections from a prior confirm attempt (never mutate shared venues).
  const venue = {
    name: (event.client_venue_name as string | null) || directoryVenue?.name || null,
    address: (event.client_venue_address as string | null) || directoryVenue?.address || null,
  };
  const pkg = (pkgRes.data ?? null) as { allowed_splits?: number[] | null; payment_terms?: string | null; payment_terms_days?: number | null } | null;
  const allowedSplits = pkg?.allowed_splits?.length ? pkg.allowed_splits : [1, 2, 3];
  const terms = (pkg?.payment_terms as "days_before" | "net_days_after") ?? "days_before";
  const termsDays = pkg?.payment_terms_days ?? 30;

  // resolve this event type's workflow (template + layout + who picks the plan)
  const journey = resolveJourney(typeRes.data, jsRes.data);
  // venue-paid event (Villa Toscana / Booked EV): no amounts ever reach the browser
  const moneyHidden = bundle?.financialsHidden === true;
  const total = moneyHidden ? 0 : bundle?.total ?? 0;
  const deposit = moneyHidden ? 0 : Number(event.deposit_value ?? 0);
  const showPayment = journeyType.step_payment && !moneyHidden;

  // Quote not finalized (payment journey, $0 total) — don't show the confirm/sign
  // form. Otherwise the client would sign a $0 agreement and be told they owe
  // nothing. confirmProposal enforces the same guard server-side.
  if (showPayment && total <= 0) {
    return (
      <Shell>
        <div className="text-center">
          <div className="text-3xl">📝</div>
          <h1 className="mt-2 text-lg font-bold text-zinc-900 dark:text-white">Your quote is being finalized</h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            We&apos;re putting the finishing touches on your pricing and will send your agreement to
            review and sign as soon as it&apos;s ready. Please reach out if you have any questions.
          </p>
        </div>
      </Shell>
    );
  }

  // office-set payment terms → a fixed, read-only schedule the client just sees
  const today = new Date().toISOString().slice(0, 10);
  const officeRows =
    journey.chooser === "office" && !moneyHidden
      ? buildScheduleRows({
          total,
          deposit,
          eventDate: event.event_date ?? null,
          terms,
          termsDays,
          plan: officePlan(event.billing_terms as BillingTerms | null, event.billing_terms_count ?? 2),
          today,
        })
      : [];
  const officeLabel =
    event.billing_terms === "net_30"
      ? "Your balance is due Net 30 — an invoice will follow."
      : event.billing_terms === "installments"
        ? "Your payments are scheduled as follows."
        : "Your balance is due in full up front.";

  return (
    <Shell>
      {errorMessage && (
        <div
          role="alert"
          aria-live="polite"
          className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          {errorMessage}
        </div>
      )}
      <div className="mb-5 text-center">
        <h1 className="text-xl font-extrabold text-zinc-900 dark:text-white">
          You&apos;re almost there, {view.greetingFirstName}! 🎉
        </h1>
        <p className="mt-1 text-sm text-zinc-500">
          {showPayment
            ? "Take a moment to confirm your details and choose the payment plan that works best for you. Then we'll have you sign and you're officially booked."
            : "Take a moment to confirm your details. Then we'll have you sign and get you set up on our app."}
        </p>
      </div>

      <ProposalForm
        token={token}
        layout={journey.layout}
        mode={journey.chooser}
        a={{
          first: view.yourInfo.first,
          last: view.yourInfo.last,
          email: view.yourInfo.email,
          cell: view.yourInfo.phone,
        }}
        b={{
          first: view.partner?.first ?? "",
          last: view.partner?.last ?? "",
          email: view.partner?.email ?? "",
          cell: view.partner?.phone ?? "",
        }}
        organization={view.yourInfo.organization}
        planners={view.planners}
        venue={{ name: venue?.name ?? "", address: venue?.address ?? "" }}
        timing={{
          date: event.event_date ?? "",
          setup: event.setup_time ?? "",
          start: event.start_time ?? "",
          end: event.end_time ?? "",
        }}
        quoteHtml={
          bundle
            ? quoteSummaryHtml(bundle, { preparedForName: view.preparedForName })
            : ""
        }
        total={total}
        deposit={deposit}
        allowedSplits={allowedSplits}
        terms={terms}
        termsDays={termsDays}
        officeRows={officeRows}
        officeLabel={officeLabel}
        hidePayment={!showPayment}
      />
    </Shell>
  );
}
