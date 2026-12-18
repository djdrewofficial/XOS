import type { SupabaseClient } from "@supabase/supabase-js";
import { processOutbox } from "@/lib/mailgun";
import { signingEmailHtml, appUrl } from "@/lib/signing";
import { runAutomations } from "@/lib/automations";

/** Split a gross PayPal charge (base + convenience fee) back into its base and
    fee using the current fee %. The client is charged base*(1+feePct/100) at order
    creation, so this recovers the base that reduces the balance. */
export function splitPaypalCharge(charged: number, feePct: number): { base: number; fee: number } {
  const base = Math.round((charged / (1 + (feePct || 0) / 100)) * 100) / 100;
  const fee = Math.round((charged - base) * 100) / 100;
  return { base, fee };
}

/* Records a completed PayPal capture into the payments table — idempotent on
   paypal_capture_id, so the capture endpoint and the webhook can both call it
   and the payment lands exactly once. Takes the GROSS charged amount and splits
   the convenience fee out HERE, so both callers credit the same base to the
   balance (the webhook used to record the fee-inclusive amount → over-credit).
   Links to the earliest still-unpaid scheduled payment and emails a receipt. */
export async function recordPaypalPayment(
  supabase: SupabaseClient,
  params: { eventId: string; chargedAmount: number; captureId: string; payerEmail: string | null; payerName?: string | null }
): Promise<{ recorded: boolean; duplicate?: boolean; base: number; fee: number }> {
  // one source of truth for the fee split — the global convenience-fee %
  const { data: ps } = await supabase
    .from("payment_settings")
    .select("paypal_fee_pct")
    .eq("id", true)
    .maybeSingle();
  const feePct = Number(ps?.paypal_fee_pct ?? 0);
  const { base, fee } = splitPaypalCharge(params.chargedAmount, feePct);

  // already recorded? (capture endpoint or webhook beat us here)
  const { data: existing } = await supabase
    .from("payments")
    .select("id")
    .eq("paypal_capture_id", params.captureId)
    .maybeSingle();
  if (existing) return { recorded: false, duplicate: true, base, fee };

  // pay_token revoked from authenticated after 00269; payment recording is
  // server-side after capture/webhook auth — use service role for the event row.
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: ev } = await admin
    .from("events")
    .select("id, client_id, name, pay_token, client:clients(first_name, email)")
    .eq("id", params.eventId)
    .maybeSingle();

  // link to the earliest scheduled payment that has no payment against it yet
  const [{ data: scheduled }, { data: priorPayments }] = await Promise.all([
    supabase.from("scheduled_payments").select("id, seq").eq("event_id", params.eventId).order("seq"),
    supabase.from("payments").select("scheduled_payment_id").eq("event_id", params.eventId).eq("status", "approved").is("deleted_at", null),
  ]);
  const taken = new Set((priorPayments ?? []).map((p) => p.scheduled_payment_id).filter(Boolean));
  const scheduledId = (scheduled ?? []).find((s) => !taken.has(s.id))?.id ?? null;

  const { data: paymentRow, error } = await supabase
    .from("payments")
    .insert({
      event_id: params.eventId,
      scheduled_payment_id: scheduledId,
      amount: base,
      processing_fee: fee,
      method: "paypal",
      status: "approved",
      paypal_capture_id: params.captureId,
      payer_name: params.payerName ?? null,
      notes: params.payerEmail
        ? `PayPal · ${params.payerEmail}${fee ? ` · +${fee.toFixed(2)} fee` : ""}`
        : "PayPal",
    })
    .select("id")
    .single();
  // a concurrent insert may win the unique index — treat as already-recorded
  if (error) {
    if (error.code === "23505") return { recorded: false, duplicate: true, base, fee };
    throw new Error(error.message);
  }
  const paymentId = paymentRow?.id as string | undefined;

  // receipt email to the client (linked to payment_id so on-payment helpers can
  // skip when this thank-you already went out for the same capture)
  const client = ev?.client as { first_name?: string; email?: string } | null;
  if (client?.email) {
    const { data: cs } = await supabase
      .from("company_settings")
      .select("company_name, from_name, from_email, reply_to")
      .eq("id", true)
      .maybeSingle();
    const companyName = cs?.company_name ?? "Xpress Entertainment";
    const first = client.first_name ?? "there";
    const amt = base.toLocaleString("en-US", { style: "currency", currency: "USD" });
    // The pay page is keyed by pay_token, NOT the event id — using the event id
    // 404s and leaks the raw UUID. Fall back to the app home if a token is missing.
    const payToken = (ev?.pay_token as string | null) ?? null;
    const payUrl = payToken ? `${appUrl()}/pay/${payToken}` : appUrl();
    await supabase.from("email_log").insert({
      event_id: params.eventId,
      payment_id: paymentId ?? null,
      to_address: client.email,
      from_name: cs?.from_name ?? companyName,
      from_address: cs?.from_email ?? null,
      reply_to: cs?.reply_to ?? null,
      subject: `Payment received — thank you, ${first}!`,
      body_html: signingEmailHtml({
        heading: "Payment received 🎉",
        bodyHtml: `<p>Thank you, ${first}! We've received your payment of <strong>${amt}</strong> for ${
          ev?.name ?? "your event"
        }.</p><p>This email is your receipt. We can't wait to celebrate with you!</p>`,
        buttonLabel: "View Your Event Balance",
        buttonUrl: payUrl,
        companyName,
      }),
    });
    await processOutbox(supabase);
  }

  // fire any "payment received" automations (welcome email, etc.)
  await runAutomations(supabase, params.eventId, "payment_received", { paymentId });

  return { recorded: true, base, fee };
}
