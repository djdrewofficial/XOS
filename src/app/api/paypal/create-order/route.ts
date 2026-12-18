import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPaypalOrder, isPaypalConfigured, paypalConfigStatus } from "@/lib/paypal";
import { loadPayInfo, withFee } from "@/lib/payInfo";
import { payVerifyRequired, isPayVerified, PAY_SESSION_COOKIE } from "@/lib/payVerify";

/* PUBLIC (middleware-exempt). Creates a PayPal order for a pay_token's event.
   The unguessable token is the authorization; the amount is validated against
   the balance server-side so the client can't pay a bogus figure.
   Persists base/fee/fee_pct on paypal_orders so capture can reject stale
   orders and record the fee with the rate frozen here (audit P4). */

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isPaypalConfigured()) {
    return NextResponse.json({ error: "Payments aren't set up yet." }, { status: 503 });
  }
  // Fail closed: never create a sandbox order on the live site (a real client would
  // "pay" into the sandbox and it would never settle). See Settings → Payment for
  // the exact env vars to set.
  const cfg = paypalConfigStatus();
  if (!cfg.safeForRealPayments) {
    console.error("[paypal] refusing to create order —", cfg.issues.join(" | "));
    return NextResponse.json(
      { error: "Card payments are temporarily unavailable — please contact us to pay another way." },
      { status: 503 },
    );
  }
  let body: { token?: string; amount?: number } = {};
  try {
    body = await req.json();
  } catch {
    /* empty */
  }
  const token = (body.token ?? "").toString();
  if (!token) return NextResponse.json({ error: "Missing token." }, { status: 400 });

  const supabase = createAdminClient();
  const info = await loadPayInfo(supabase, token);
  if (!info) return NextResponse.json({ error: "This payment link isn't valid." }, { status: 404 });
  if (info.balance <= 0) return NextResponse.json({ error: "This event is paid in full." }, { status: 400 });

  if (await payVerifyRequired(supabase, token)) {
    const sess = (await cookies()).get(PAY_SESSION_COOKIE)?.value ?? null;
    if (!(await isPayVerified(supabase, token, sess))) {
      return NextResponse.json({ error: "Please verify your phone to continue." }, { status: 401 });
    }
  }

  if (!info.settings.paypalEnabled) {
    return NextResponse.json({ error: "Card payments aren't available right now." }, { status: 400 });
  }

  // clamp the requested base amount to (0, balance]; default to the suggested figure.
  // PayPal charges base + the convenience fee; capture re-splits with this fee_pct.
  const requested = Number(body.amount);
  const base = Math.min(
    info.balance,
    Number.isFinite(requested) && requested > 0 ? requested : info.suggested
  );
  if (!(base > 0)) return NextResponse.json({ error: "Invalid amount." }, { status: 400 });
  const feePct = info.settings.paypalFeePct;
  const charge = withFee(base, feePct);
  const feeAmount = Math.round((charge - base) * 100) / 100;

  const result = await createPaypalOrder(charge, {
    customId: info.eventId,
    description: `Payment for ${info.eventName ?? "your event"}`,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });

  const { error: insertErr } = await supabase.from("paypal_orders").insert({
    paypal_order_id: result.id,
    event_id: info.eventId,
    pay_token: token,
    base_amount: base,
    fee_amount: feeAmount,
    fee_pct: feePct,
    charged_amount: charge,
    currency: "USD",
    status: "created",
  });
  if (insertErr) {
    console.error("[paypal] failed to persist order snapshot", insertErr.message);
    return NextResponse.json(
      { error: "Could not start this payment. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ id: result.id });
}
