import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { capturePaypalOrder, getPaypalOrder, isPaypalConfigured, paypalConfigStatus } from "@/lib/paypal";
import { loadPayInfo } from "@/lib/payInfo";
import { recordPaypalPayment } from "@/lib/paypalRecord";
import { assertPaypalOrderFresh } from "@/lib/paypalOrderGuard";
import { payVerifyRequired, isPayVerified, PAY_SESSION_COOKIE } from "@/lib/payVerify";

/* PUBLIC (middleware-exempt). Captures an approved order and records the
   payment. Money only moves on capture; we record only when COMPLETED.
   Recording is idempotent (paypal_capture_id), so the webhook can't double it.
   Audit P4: recheck stored order vs current balance + event/currency BEFORE
   capture; reject/void stale orders with a clear client message. */

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isPaypalConfigured()) {
    return NextResponse.json({ error: "Payments aren't set up yet." }, { status: 503 });
  }
  // Fail closed: on the live site in sandbox mode, don't capture/record — that would
  // book fake sandbox money against a real balance.
  const cfg = paypalConfigStatus();
  if (!cfg.safeForRealPayments) {
    console.error("[paypal] refusing to capture order —", cfg.issues.join(" | "));
    return NextResponse.json(
      { error: "Card payments are temporarily unavailable — please contact us to pay another way." },
      { status: 503 },
    );
  }
  let body: { token?: string; orderId?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty */
  }
  const token = (body.token ?? "").toString();
  const orderId = (body.orderId ?? "").toString();
  if (!token || !orderId) return NextResponse.json({ error: "Missing token or order." }, { status: 400 });

  const supabase = createAdminClient();
  const info = await loadPayInfo(supabase, token);
  if (!info) return NextResponse.json({ error: "This payment link isn't valid." }, { status: 404 });

  if (await payVerifyRequired(supabase, token)) {
    const sess = (await cookies()).get(PAY_SESSION_COOKIE)?.value ?? null;
    if (!(await isPayVerified(supabase, token, sess))) {
      return NextResponse.json({ error: "Please verify your phone to continue." }, { status: 401 });
    }
  }

  // Nothing owed → don't capture.
  if (info.balance <= 0) {
    return NextResponse.json({ error: "This event is already paid in full." }, { status: 400 });
  }

  const { data: stored } = await supabase
    .from("paypal_orders")
    .select("paypal_order_id, event_id, base_amount, fee_amount, fee_pct, charged_amount, currency, status")
    .eq("paypal_order_id", orderId)
    .maybeSingle();

  // Live PayPal order details (event / currency / amount) before money moves.
  const live = await getPaypalOrder(orderId);
  const paypalSnap = live.ok
    ? {
        customId: live.order.customId,
        currencyCode: live.order.currencyCode,
        amount: live.order.amount,
      }
    : null;

  const fresh = assertPaypalOrderFresh({
    order: stored
      ? {
          paypal_order_id: stored.paypal_order_id as string,
          event_id: stored.event_id as string,
          base_amount: Number(stored.base_amount),
          fee_amount: Number(stored.fee_amount),
          fee_pct: Number(stored.fee_pct),
          charged_amount: Number(stored.charged_amount),
          currency: (stored.currency as string) ?? "USD",
          status: (stored.status as string) ?? "created",
        }
      : null,
    payEventId: info.eventId,
    currentBalance: info.balance,
    paypal: paypalSnap,
  });

  if (!fresh.ok) {
    if (stored && (fresh.code === "stale_balance" || fresh.code === "amount_mismatch" || fresh.code === "wrong_event" || fresh.code === "wrong_currency")) {
      await supabase
        .from("paypal_orders")
        .update({ status: "stale_rejected", updated_at: new Date().toISOString() })
        .eq("paypal_order_id", orderId)
        .eq("status", "created");
    }
    // CAPTURE-intent orders cannot be remotely voided after approval — refusing
    // capture and marking stale_rejected is the void. They expire at PayPal.
    return NextResponse.json({ error: fresh.message }, { status: 409 });
  }

  const result = await capturePaypalOrder(orderId);
  if (!result.ok) return NextResponse.json({ error: "Payment could not be completed." }, { status: 502 });
  const { capture } = result;
  if (!capture.completed || !capture.captureId || capture.amount == null) {
    return NextResponse.json({ error: "Payment was not completed." }, { status: 402 });
  }
  // Defense in depth: event + currency again on the capture resource.
  if (capture.customId && capture.customId !== info.eventId) {
    console.error("[paypal] custom_id mismatch after capture", capture.customId, info.eventId);
    return NextResponse.json({ error: "Payment does not match this event." }, { status: 409 });
  }
  if (capture.currencyCode && capture.currencyCode.toUpperCase() !== "USD") {
    return NextResponse.json({ error: "Unexpected payment currency." }, { status: 409 });
  }

  const feePct = stored ? Number(stored.fee_pct) : null;
  const rec = await recordPaypalPayment(supabase, {
    eventId: info.eventId,
    chargedAmount: capture.amount,
    captureId: capture.captureId,
    payerEmail: capture.payerEmail,
    payerName: capture.payerName,
    feePct,
    paypalOrderId: orderId,
  });

  await supabase
    .from("paypal_orders")
    .update({
      status: "captured",
      capture_id: capture.captureId,
      updated_at: new Date().toISOString(),
    })
    .eq("paypal_order_id", orderId);

  // Money already moved at PayPal — if somehow base still exceeds what was owed
  // at the pre-check (true simultaneous double-capture), alert staff.
  if (rec.recorded && rec.base > info.balance + 0.01) {
    try {
      await supabase.rpc("create_notification", {
        p_type: "system_alert",
        p_title: "PayPal payment exceeds balance",
        p_body: `${info.eventName ?? "Event"}: captured $${rec.base.toFixed(2)} against a $${info.balance.toFixed(2)} balance — may need a partial refund.`,
        p_href: `/events/${info.eventId}`,
      });
    } catch {
      /* alert is best-effort */
    }
  }

  return NextResponse.json({ ok: true, amount: rec.base, fee: rec.fee, charged: capture.amount });
}
