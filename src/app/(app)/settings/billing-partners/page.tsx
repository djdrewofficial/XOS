import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { canEditPayerModel, isPayerModelColumnMissing, readPayerModelFlag } from "@/lib/payer/flag";
import { Section, Row, Note } from "@/components/SettingsForm";
import SaveButton from "@/components/SaveButton";
import EntityPicker from "@/components/EntityPicker";
import {
  setPayerModelEnabled,
  createBillingPartner,
  updateBillingPartner,
  createPayerRule,
  updatePayerRule,
  deletePayerRule,
} from "./actions";

export const dynamic = "force-dynamic";

type Partner = {
  id: string;
  kind: string;
  name: string;
  venue_id: string | null;
  billing_email: string | null;
  billing_contact: string | null;
  terms_days: number;
  due_basis: string;
  is_active: boolean;
};

type Rule = {
  id: string;
  billing_partner_id: string;
  venue_id: string | null;
  line_kind: string;
  payer: string;
  priority: number;
  is_active: boolean;
  notes: string | null;
};

export default async function BillingPartnersPage() {
  await requireModule("settings", "view", { mode: "redirect" });
  const me = await getMe();
  const canEdit = canEditPayerModel(me);
  if (!canEdit) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Billing partners</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          Only the owner or an admin can edit billing partners and the Who pays flag.
        </div>
      </div>
    );
  }

  const supabase = await createClient();
  const [
    { data: settings, error: settingsErr },
    { data: partners, error: partnersErr },
    { data: rules },
    { data: venues },
  ] = await Promise.all([
    supabase.from("company_settings").select("payer_model_enabled").eq("id", true).maybeSingle(),
    supabase.from("billing_partners").select("*").order("name"),
    supabase.from("billing_payer_rules").select("*").order("priority"),
    supabase.from("venues").select("id, name").order("name"),
  ]);

  const columnMissing = isPayerModelColumnMissing(settingsErr);
  const tablesMissing =
    partnersErr?.code === "42P01" ||
    partnersErr?.message?.toLowerCase().includes("does not exist") ||
    columnMissing;

  if (tablesMissing) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Billing partners</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Apply migration{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00261_payer_model.sql</code> (and the
            seed if you want Villa Toscana) in the Supabase SQL editor, then refresh this page.
          </p>
        </div>
      </div>
    );
  }

  const flagOn = readPayerModelFlag(settings, settingsErr);
  const venueName = new Map((venues ?? []).map((v) => [v.id as string, v.name as string]));
  const rulesByPartner = new Map<string, Rule[]>();
  for (const r of (rules ?? []) as Rule[]) {
    const list = rulesByPartner.get(r.billing_partner_id) ?? [];
    list.push(r);
    rulesByPartner.set(r.billing_partner_id, list);
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="mb-1 text-xs text-zinc-400">
        <Link href="/settings/general" className="hover:text-brand">
          Settings
        </Link>{" "}
        / Billing partners
      </div>
      <h1 className="page-title mb-1">Billing partners</h1>
      <p className="mb-5 text-sm text-zinc-500">
        Who besides the couple can owe Xpress (venue partners). When the Who pays flag is on, fee lines and payments
        can be split between the client and a partner. Dry-run is read-only — it never writes.
      </p>

      <form action={setPayerModelEnabled} className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <div className="text-sm font-semibold text-zinc-900 dark:text-white">Who pays (payer model)</div>
          <p className="text-xs text-zinc-500">
            Off by default. When on, partner venues can owe package/fees while the couple still sees and pays their
            own lines. Classic venue-paid hide_financials behavior stays when off.
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="payer_model_enabled"
            defaultChecked={flagOn}
            className="size-4 accent-brand"
          />
          Enabled
        </label>
        <SaveButton>Save flag</SaveButton>
      </form>

      <div className="flex flex-wrap gap-3 text-sm">
        <Link
          href="/settings/billing-partners/dry-run"
          className="btn-ghost px-3 py-1.5 font-semibold text-brand dark:text-brand-lighter"
        >
          Dry-run report →
        </Link>
        <Link href="/payments/receivables" className="btn-ghost px-3 py-1.5">
          Venue receivables →
        </Link>
      </div>

      <Section title="Partners">
        <Note>Active venue partners match events by venue. Terms days = net days after the event date.</Note>
        {((partners ?? []) as Partner[]).length === 0 && (
          <Row label="None yet">
            <span className="text-sm text-zinc-500">Add a partner below.</span>
          </Row>
        )}
        {((partners ?? []) as Partner[]).map((p) => {
          const partnerRules = rulesByPartner.get(p.id) ?? [];
          return (
            <div key={p.id} className="border-b border-zinc-100 last:border-0 dark:border-white/[0.05]">
              <form action={updateBillingPartner.bind(null, p.id)} className="space-y-3 px-4 py-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="label-xs">Name</label>
                    <input name="name" defaultValue={p.name} required className="input w-full" />
                  </div>
                  <div>
                    <label className="label-xs">Linked venue</label>
                    <EntityPicker
                      kind="venue"
                      name="venue_id"
                      defaultValue={p.venue_id ?? ""}
                      defaultLabel={p.venue_id ? venueName.get(p.venue_id) : undefined}
                    />
                  </div>
                  <div>
                    <label className="label-xs">Billing contact</label>
                    <input name="billing_contact" defaultValue={p.billing_contact ?? ""} className="input w-full" />
                  </div>
                  <div>
                    <label className="label-xs">Billing email</label>
                    <input
                      name="billing_email"
                      type="email"
                      defaultValue={p.billing_email ?? ""}
                      className="input w-full"
                    />
                  </div>
                  <div>
                    <label className="label-xs">Terms (days after event)</label>
                    <input
                      name="terms_days"
                      type="number"
                      min={0}
                      defaultValue={p.terms_days}
                      className="input w-28"
                    />
                  </div>
                  <div>
                    <label className="label-xs">Due basis</label>
                    <select name="due_basis" defaultValue={p.due_basis} className="input w-full">
                      <option value="after_event">After event</option>
                      <option value="on_invoice">On invoice</option>
                      <option value="net_from_event">Net from event</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-sm">
                    <input type="checkbox" name="is_active" defaultChecked={p.is_active} className="size-4 accent-brand" />
                    Active
                  </label>
                  <span className="text-xs uppercase tracking-wide text-zinc-400">{p.kind}</span>
                  <SaveButton className="btn-ghost px-3 py-1.5 text-xs">Save partner</SaveButton>
                </div>
              </form>

              <div className="bg-zinc-50/80 px-4 py-3 dark:bg-white/[0.02]">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Payer rules</div>
                <ul className="mb-3 space-y-2">
                  {partnerRules.map((r) => (
                    <li key={r.id} className="rounded-md border border-zinc-200 bg-white p-2 dark:border-white/10 dark:bg-zinc-900/40">
                      <form action={updatePayerRule.bind(null, r.id)} className="flex flex-wrap items-end gap-2">
                        <div>
                          <label className="label-xs">Line</label>
                          <select name="line_kind" defaultValue={r.line_kind} className="input w-32 py-1">
                            {["package", "addon", "overtime", "travel", "setup_fee", "fees", "any"].map((k) => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="label-xs">Payer</label>
                          <select name="payer" defaultValue={r.payer} className="input w-28 py-1">
                            <option value="venue">Venue</option>
                            <option value="client">Client</option>
                          </select>
                        </div>
                        <div>
                          <label className="label-xs">Priority</label>
                          <input
                            name="priority"
                            type="number"
                            defaultValue={r.priority}
                            className="input w-20 py-1"
                          />
                        </div>
                        <div className="min-w-40 flex-1">
                          <label className="label-xs">Notes</label>
                          <input name="notes" defaultValue={r.notes ?? ""} className="input w-full py-1" />
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs">
                          <input type="checkbox" name="is_active" defaultChecked={r.is_active} className="size-3.5 accent-brand" />
                          On
                        </label>
                        <button type="submit" className="btn-ghost px-2 py-1 text-xs">
                          Save
                        </button>
                      </form>
                      <form action={deletePayerRule.bind(null, r.id)} className="mt-1">
                        <button type="submit" className="text-[11px] text-red-600 hover:underline dark:text-red-400">
                          Delete rule
                        </button>
                      </form>
                    </li>
                  ))}
                  {partnerRules.length === 0 && (
                    <li className="text-xs text-zinc-400">No rules yet — add one below.</li>
                  )}
                </ul>
                <form action={createPayerRule} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="billing_partner_id" value={p.id} />
                  {p.venue_id ? <input type="hidden" name="venue_id" value={p.venue_id} /> : null}
                  <div>
                    <label className="label-xs">Line</label>
                    <select name="line_kind" defaultValue="package" className="input w-32 py-1">
                      {["package", "addon", "overtime", "travel", "setup_fee", "fees", "any"].map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label-xs">Payer</label>
                    <select name="payer" defaultValue="venue" className="input w-28 py-1">
                      <option value="venue">Venue</option>
                      <option value="client">Client</option>
                    </select>
                  </div>
                  <div>
                    <label className="label-xs">Priority</label>
                    <input name="priority" type="number" defaultValue={100} className="input w-20 py-1" />
                  </div>
                  <div className="min-w-40 flex-1">
                    <label className="label-xs">Notes</label>
                    <input name="notes" className="input w-full py-1" placeholder="Optional" />
                  </div>
                  <SaveButton className="btn-ghost px-3 py-1 text-xs" savedLabel="Added">
                    Add rule
                  </SaveButton>
                </form>
              </div>
            </div>
          );
        })}
      </Section>

      <Section title="Add partner">
        <form action={createBillingPartner} className="space-y-3 px-4 py-4">
          <input type="hidden" name="kind" value="venue" />
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="label-xs">Name</label>
              <input name="name" required className="input w-full" placeholder="e.g. Villa Toscana Miami" />
            </div>
            <div>
              <label className="label-xs">Linked venue</label>
              <EntityPicker kind="venue" name="venue_id" />
            </div>
            <div>
              <label className="label-xs">Terms (days after event)</label>
              <input name="terms_days" type="number" min={0} defaultValue={0} className="input w-28" />
            </div>
            <div>
              <label className="label-xs">Due basis</label>
              <select name="due_basis" defaultValue="after_event" className="input w-full">
                <option value="after_event">After event</option>
                <option value="on_invoice">On invoice</option>
                <option value="net_from_event">Net from event</option>
              </select>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" name="is_active" defaultChecked className="size-4 accent-brand" />
            Active
          </label>
          <div>
            <SaveButton savedLabel="Added">Add partner</SaveButton>
          </div>
        </form>
      </Section>
    </div>
  );
}
