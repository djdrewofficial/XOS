"use client";

import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faEnvelope,
  faCommentSms,
  faXmark,
  faChevronRight,
  faUserPlus,
} from "@fortawesome/free-solid-svg-icons";
import type { EventAccount, SentEmail, SentText } from "@/lib/eventAccount";
import type { EventVendor, Person } from "@/lib/planning";
import MakePayment from "@/components/planner/MakePayment";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
const fmtDateTime = (d: string | null) =>
  d
    ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "—";

export default function MyEventTab({
  account,
  messages,
  paypalClientId,
  people,
  vendors,
  photoboothLabel,
  onInvite,
  onVendors,
  onPeople,
  onPhotobooth,
}: {
  account: EventAccount | null;
  messages: { emails: SentEmail[]; texts: SentText[] };
  paypalClientId: string | null;
  people?: { hosts: Person[]; guests: Person[] };
  vendors?: EventVendor[];
  photoboothLabel?: string | null;
  onInvite?: () => void;
  onVendors?: () => void;
  onPeople?: () => void;
  onPhotobooth?: () => void;
}) {
  const [openEmail, setOpenEmail] = useState<SentEmail | null>(null);

  if (!account) {
    return (
      <div className="xpl-card xpl-card-pad text-center text-sm text-[var(--xpl-ink-3)]">
        Your event details will appear here once your booking is set up.
      </div>
    );
  }

  const fin = account.financialsVisible;
  const recent = [
    ...messages.emails.map((e) => ({
      id: e.id,
      kind: "email" as const,
      title: e.subject || "(no subject)",
      at: e.sentAt,
      email: e,
    })),
    ...messages.texts.map((t) => ({
      id: t.id,
      kind: "text" as const,
      title: t.body || "(no content)",
      at: t.sentAt,
      email: null as SentEmail | null,
    })),
  ]
    .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")))
    .slice(0, 8);

  return (
    <>
      <div className="xpl-topbar">
        <div>
          <p className="xpl-eyebrow">Booking &amp; event details</p>
          <h1 className="xpl-page-title">My Event</h1>
        </div>
        <div className="xpl-topbar-actions">
          {onInvite && (
            <button type="button" className="xpl-btn-soft" onClick={onInvite}>
              <FontAwesomeIcon icon={faUserPlus} /> Invite a guest
            </button>
          )}
          {fin && account.balance > 0.005 && account.payToken && (account.paypalEnabled || account.zelle) && (
            <MakePayment
              token={account.payToken}
              clientId={account.paypalEnabled ? paypalClientId : null}
              feePct={account.feePct}
              balance={account.balance}
              installments={account.schedule
                .filter((s) => !s.paid && s.amount > 0)
                .map((s) => ({ id: s.id, label: s.label, dueDate: s.dueDate, amount: s.amount }))}
              zelle={account.zelle}
              triggerClassName="xpl-btn-red"
              triggerLabel={`Make a payment >`}
            />
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Payments */}
        <section className="xpl-card xpl-card-pad">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Your investment</p>
              <h2 className="xpl-serif text-[24px]">Payments &amp; Schedule</h2>
            </div>
          </div>

          {fin ? (
            <>
              <div className="grid grid-cols-3 gap-2 rounded-2xl bg-[var(--xpl-surface-2)] p-3">
                <Stat label="Total" value={money(account.total)} />
                <Stat label="Paid" value={money(account.paid)} cls="text-[var(--xpl-success)]" />
                <Stat
                  label="Balance"
                  value={money(account.balance)}
                  cls={account.balance > 0 ? "text-[var(--xpl-purple)]" : "text-[var(--xpl-success)]"}
                />
              </div>

              <ul className="mt-4 space-y-2">
                {account.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 text-[var(--xpl-ink-2)]">
                      {p.reason || p.method || "Payment"}
                      <span className="text-[var(--xpl-ink-3)]"> · {fmtDate(p.paidAt)}</span>
                      {p.pending && (
                        <span className="ml-2 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                          Pending staff verification
                        </span>
                      )}
                    </span>
                    <span className={`shrink-0 font-bold ${p.pending ? "text-[var(--xpl-ink-3)]" : "text-[var(--xpl-success)]"}`}>
                      {money(p.amount)}
                    </span>
                  </li>
                ))}
                {account.schedule
                  .filter((s) => !s.paid)
                  .map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
                      <span className="text-[var(--xpl-ink-2)]">
                        {s.label || `Payment ${s.seq}`}
                        {s.dueDate ? <span className="text-[var(--xpl-ink-3)]"> · Due {fmtDate(s.dueDate)}</span> : null}
                      </span>
                      <span className="shrink-0 font-bold">{money(s.amount)}</span>
                    </li>
                  ))}
              </ul>

              {account.balance > 0.005 && account.payToken && (account.paypalEnabled || account.zelle) && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--xpl-line)] pt-4">
                  <p className="text-xs text-[var(--xpl-ink-3)]">
                    {account.zelle ? "Pay via Zelle (zero fee) or PayPal / Card" : "Pay via PayPal / Card"}
                  </p>
                  <MakePayment
                    token={account.payToken}
                    clientId={account.paypalEnabled ? paypalClientId : null}
                    feePct={account.feePct}
                    balance={account.balance}
                    installments={account.schedule
                      .filter((s) => !s.paid && s.amount > 0)
                      .map((s) => ({ id: s.id, label: s.label, dueDate: s.dueDate, amount: s.amount }))}
                    zelle={account.zelle}
                    triggerClassName="xpl-btn-purple"
                    triggerLabel={`Pay ${money(account.balance)} ->`}
                  />
                </div>
              )}
              {account.billingTerms && (
                <p className="mt-3 text-xs leading-relaxed text-[var(--xpl-ink-3)]">{account.billingTerms}</p>
              )}
            </>
          ) : (
            <p className="text-sm text-[var(--xpl-ink-3)]">Reach out to your Xpress team for any billing questions.</p>
          )}
        </section>

        {/* Package */}
        <section className="xpl-card xpl-card-pad">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Your Xpress package</p>
              <h2 className="xpl-serif text-[24px]">What&apos;s Included</h2>
            </div>
            {account.includedHours != null && (
              <span className="xpl-pill-progress">
                {account.includedHours} hour{account.includedHours === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <div className="rounded-2xl bg-[var(--xpl-purple-deep)] p-4 text-white">
            <p className="xpl-serif text-[22px]">{account.packageName ?? "Custom package"}</p>
            {account.packageDescription && (
              <p className="mt-2 text-sm leading-relaxed text-white/75">{account.packageDescription}</p>
            )}
            {fin && account.packagePrice != null && !account.packageIncludedBy && (
              <p className="mt-3 text-lg font-bold">{money(account.packagePrice)}</p>
            )}
            {fin && account.packageIncludedBy && (
              <p className="mt-3 text-sm font-semibold text-white/80">{account.packageIncludedBy}</p>
            )}
          </div>
          {account.addons.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {account.addons.map((a, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--xpl-surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--xpl-purple)]"
                >
                  + {a.qty > 1 ? `${a.qty}× ` : ""}
                  {a.name}
                  {fin && a.price != null && !a.includedBy ? ` (${money(a.price)})` : a.includedBy ? ` (${a.includedBy})` : ""}
                </span>
              ))}
            </div>
          )}
          {(photoboothLabel != null || onPhotobooth) && (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-[var(--xpl-sunken)] px-3 py-3">
              <div>
                <p className="text-sm font-bold text-[var(--xpl-ink)]">Photo Booth setup</p>
                <p className="text-xs text-[var(--xpl-ink-3)]">{photoboothLabel || "Open setup"}</p>
              </div>
              {onPhotobooth && (
                <button type="button" className="xpl-pill-done" onClick={onPhotobooth}>
                  Ready
                </button>
              )}
            </div>
          )}
        </section>

        {/* People */}
        {people && (
          <section className="xpl-card xpl-card-pad">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Collaboration</p>
                <h2 className="xpl-serif text-[24px]">People &amp; Guest Access</h2>
              </div>
              {onInvite && (
                <button type="button" className="xpl-btn-soft" onClick={onInvite}>
                  + Invite
                </button>
              )}
            </div>
            <ul className="space-y-2">
              {[...people.hosts, ...people.guests].map((p) => (
                <li key={p.id} className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--xpl-purple)] text-sm font-bold text-white">
                    {(p.name || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-[var(--xpl-ink)]">{p.name}</p>
                    <p className="text-xs text-[var(--xpl-ink-3)]">
                      {[
                        p.role?.trim() || (p.kind === "host" ? "Host" : "Guest"),
                        p.hasAccount ? "Full access" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                </li>
              ))}
              {people.hosts.length + people.guests.length === 0 && (
                <li className="text-sm text-[var(--xpl-ink-3)]">No people added yet.</li>
              )}
            </ul>
            {onPeople && (
              <button type="button" className="xpl-link-red mt-3" onClick={onPeople}>
                Manage →
              </button>
            )}
          </section>
        )}

        {/* Vendors */}
        {vendors && (
          <section className="xpl-card xpl-card-pad">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Your event pros</p>
                <h2 className="xpl-serif text-[24px]">Vendor Team</h2>
              </div>
              <span className="text-xs font-bold text-[var(--xpl-ink-3)]">{vendors.length} vendors</span>
            </div>
            <ul className="space-y-2">
              {vendors.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold text-[var(--xpl-ink-3)]">{v.role || "Vendor"}</span>
                  <span className="text-right font-bold text-[var(--xpl-ink)]">
                    {v.company_name || v.contact_name || "—"}
                    {v.contact_name && v.company_name ? (
                      <span className="block text-xs font-medium text-[var(--xpl-ink-3)]">{v.contact_name}</span>
                    ) : null}
                  </span>
                </li>
              ))}
              {vendors.length === 0 && <li className="text-sm text-[var(--xpl-ink-3)]">No vendors added yet.</li>}
            </ul>
            {onVendors && (
              <button type="button" className="xpl-link-red mt-3" onClick={onVendors}>
                Manage →
              </button>
            )}
          </section>
        )}

        {/* Messages */}
        <section className="xpl-card xpl-card-pad lg:col-span-2">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">From Xpress</p>
              <h2 className="xpl-serif text-[24px]">Recent Messages</h2>
            </div>
            <span className="text-xs font-bold text-[var(--xpl-ink-3)]">
              Emails &amp; Texts · {messages.emails.length + messages.texts.length}
            </span>
          </div>
          {recent.length === 0 ? (
            <p className="text-sm text-[var(--xpl-ink-3)]">No messages yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--xpl-line)]">
              {recent.map((m) => (
                <li key={`${m.kind}-${m.id}`} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[var(--xpl-ink)]">
                      <FontAwesomeIcon
                        icon={m.kind === "email" ? faEnvelope : faCommentSms}
                        className="mr-2 text-[var(--xpl-purple)]"
                      />
                      {m.title}
                    </p>
                    <p className="text-xs text-[var(--xpl-ink-3)]">
                      {m.kind === "email" ? "Email" : "Text"} · {fmtDateTime(m.at)}
                    </p>
                  </div>
                  {m.email && (
                    <button type="button" className="xpl-link-red shrink-0" onClick={() => setOpenEmail(m.email!)}>
                      View <FontAwesomeIcon icon={faChevronRight} className="ml-1" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {openEmail && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setOpenEmail(null)}
        >
          <div
            className="my-8 flex max-h-[calc(100vh-4rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--xpl-line)] px-5 py-4">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[var(--xpl-ink)]">{openEmail.subject || "(no subject)"}</h3>
                <p className="mt-0.5 text-xs text-[var(--xpl-ink-3)]">
                  {fmtDateTime(openEmail.sentAt)}
                  {openEmail.to ? ` · to ${openEmail.to}` : ""}
                </p>
              </div>
              <button type="button" onClick={() => setOpenEmail(null)} className="text-[var(--xpl-ink-3)]">
                <FontAwesomeIcon icon={faXmark} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto bg-white p-5">
              {openEmail.bodyHtml ? (
                <div
                  className="prose prose-sm mx-auto max-w-none text-[var(--xpl-ink)]"
                  dangerouslySetInnerHTML={{ __html: openEmail.bodyHtml }}
                />
              ) : (
                <p className="text-sm text-[var(--xpl-ink-3)]">No content available for this email.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, cls }: { label: string; value: string; cls?: string }) {
  return (
    <div className="text-center">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--xpl-ink-3)]">{label}</p>
      <p className={`mt-1 text-base font-bold ${cls ?? "text-[var(--xpl-ink)]"}`}>{value}</p>
    </div>
  );
}
