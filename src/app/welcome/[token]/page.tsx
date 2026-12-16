import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadPayInfo, payTokenEventPast, payTokenFinancialsHidden } from "@/lib/payInfo";
import { payVerifyRequired, isPayVerified, PAY_SESSION_COOKIE } from "@/lib/payVerify";
import WelcomePayment from "@/components/WelcomePayment";
import PayGate from "@/components/PayGate";
import {
  detectClientStoreDeviceFromHeaders,
  storeCtaForDevice,
  type ClientStoreCta,
} from "@/lib/clientAppStores";

/* PUBLIC payment step — where the sign flow forwards a newly booked client to
   set up autopay or make a one-time payment. Planning continues in the Xpress
   app (App Store / Play when live); the web planning page is the Android
   fallback while Play is in review. */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="public-page flex min-h-screen items-center justify-center bg-zinc-100 p-4 dark:bg-zinc-950">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-zinc-900 sm:p-8">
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

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Primary "start planning" CTA: App Store (iOS/desktop) or Android coming-soon + web planning. */
function PlanningCta({
  storeCta,
  webHref,
  primaryClass,
  label = "Start planning — get the app →",
  skipLabel = "Skip to the app →",
  skip = false,
}: {
  storeCta: ClientStoreCta;
  webHref: string;
  primaryClass: string;
  label?: string;
  skipLabel?: string;
  skip?: boolean;
}) {
  if (storeCta.kind === "link") {
    return (
      <a href={storeCta.url} target="_blank" rel="noopener noreferrer" className={primaryClass}>
        {skip ? skipLabel : label}
      </a>
    );
  }
  return (
    <div className={skip ? "mt-1 text-center" : "mt-4 text-center"}>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {storeCta.message}. You can keep planning on the web for now.
      </p>
      <a href={webHref} className={skip ? "mt-1 inline-block text-xs font-semibold text-brand underline dark:text-brand-lighter" : primaryClass}>
        {skip ? "Skip to planning on the web →" : "Plan on the web →"}
      </a>
    </div>
  );
}

export default async function WelcomePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = createAdminClient();
  const [info, hdrs] = await Promise.all([loadPayInfo(supabase, token), headers()]);
  const storeCta = storeCtaForDevice(detectClientStoreDeviceFromHeaders(hdrs));
  const webPlanHref = `/vibo/${token}`;
  const primaryBtn =
    "mt-4 inline-block rounded-xl bg-gradient-to-r from-brand to-brand-light px-6 py-2.5 text-sm font-bold text-white shadow-lg shadow-brand/30";
  const skipClass = "mt-1 block text-center text-xs font-semibold text-brand underline dark:text-brand-lighter";

  if (!info && (await payTokenFinancialsHidden(supabase, token))) {
    return (
      <Shell>
        <div className="text-center">
          <h1 className="text-xl font-extrabold text-zinc-900 dark:text-white">You&apos;re booked! 🎉</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Your entertainment is arranged through your venue — let&apos;s start planning your music.
          </p>
          <PlanningCta storeCta={storeCta} webHref={webPlanHref} primaryClass={primaryBtn} />
        </div>
      </Shell>
    );
  }

  if (!info && (await payTokenEventPast(supabase, token))) {
    return (
      <Shell>
        <h1 className="text-center text-sm font-normal text-zinc-600 dark:text-zinc-400">
          Your event date has passed, so online payment is closed. Please reach out to us about any remaining
          balance.
        </h1>
      </Shell>
    );
  }

  if (!info) {
    return (
      <Shell>
        <h1 className="text-center text-sm font-normal text-zinc-600 dark:text-zinc-400">
          This link isn&apos;t valid. Please reach out to us for an updated one.
        </h1>
      </Shell>
    );
  }

  const first = info.firstName ?? "there";
  // Only "paid in full" once the event is actually priced — a $0 total means the
  // quote isn't finished, not that nothing is owed.
  const paidInFull = info.priced && info.balance <= 0;

  // Phone-verification gate: until the client verifies the number on file, hide
  // the balance and pay options. Skipped when paid in full, unpriced, or gate off.
  let needsVerify = false;
  if (info.priced && !paidInFull && (await payVerifyRequired(supabase, token))) {
    const sess = (await cookies()).get(PAY_SESSION_COOKIE)?.value ?? null;
    needsVerify = !(await isPayVerified(supabase, token, sess));
  }

  return (
    <Shell>
      <div className="mb-5 text-center">
        <h1 className="text-xl font-extrabold text-zinc-900 dark:text-white">
          {paidInFull ? `You're all set, ${first}! 🎉` : `You're booked, ${first}! 🎉`}
        </h1>
        {!paidInFull && (
          <p className="mt-1 text-sm text-zinc-500">
            {!info.priced
              ? "We're finalizing your pricing — you can start planning now and we'll follow up."
              : needsVerify
                ? "Let's verify it's you before we pull up your payment."
                : "Let's take care of your payment to lock everything in."}
          </p>
        )}
      </div>

      {!info.priced ? (
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-5 py-6 text-center dark:border-white/10 dark:bg-white/[0.03]">
          <div className="text-2xl">📝</div>
          <div className="mt-1 font-bold text-zinc-800 dark:text-zinc-200">Your quote is being finalized</div>
          <div className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            We&apos;ll send your pricing shortly. In the meantime, you can get a head start on planning.
          </div>
          <PlanningCta storeCta={storeCta} webHref={webPlanHref} primaryClass={primaryBtn} />
        </div>
      ) : paidInFull ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-6 text-center dark:border-emerald-500/30 dark:bg-emerald-500/10">
          <div className="text-2xl">✅</div>
          <div className="mt-1 font-bold text-emerald-800 dark:text-emerald-300">You&apos;re all paid up</div>
          <div className="mt-1 text-sm text-emerald-700 dark:text-emerald-400">
            Nothing is owed right now. Let&apos;s start planning!
          </div>
          <PlanningCta storeCta={storeCta} webHref={webPlanHref} primaryClass={primaryBtn} />
        </div>
      ) : needsVerify ? (
        <PayGate token={token} />
      ) : (
        <>
          <dl className="mb-5 space-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex justify-between"><dt className="text-zinc-500">Total Investment</dt><dd className="font-semibold">{money(info.total)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Paid so far</dt><dd className="text-emerald-600 dark:text-emerald-400">{money(info.paid)}</dd></div>
            <div className="flex justify-between border-t border-zinc-200 pt-1.5 dark:border-white/10">
              <dt className="font-semibold text-zinc-700 dark:text-zinc-200">Balance</dt>
              <dd className="font-bold text-zinc-900 dark:text-white">{money(info.balance)}</dd>
            </div>
          </dl>

          <WelcomePayment
            token={token}
            paypalClientId={process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID ?? null}
            suggested={info.suggested}
            balance={info.balance}
            feePct={info.settings.paypalFeePct}
            paypalEnabled={info.settings.onlinePayEnabled && info.settings.paypalEnabled}
            zelleEnabled={info.settings.onlinePayEnabled && info.settings.zelleEnabled}
            zelleDisplayName={info.settings.zelleDisplayName}
            zelleHandle={info.settings.zelleHandle}
            zelleMemo={info.settings.zelleMemo}
          />

          <p className="mt-4 text-center text-[11px] text-zinc-400">A receipt is emailed once your payment completes.</p>
          <PlanningCta
            storeCta={storeCta}
            webHref={webPlanHref}
            primaryClass={skipClass}
            skip
          />
        </>
      )}

      <p className="mt-5 text-center text-[10px] text-zinc-400">
        <a href="/privacy" className="hover:underline">Privacy</a> · <a href="/terms" className="hover:underline">Terms</a>
      </p>
    </Shell>
  );
}
