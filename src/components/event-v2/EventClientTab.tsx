import type { ReactNode } from "react";
import Link from "next/link";
import SaveButton from "@/components/SaveButton";
import ClientPicker from "@/components/ClientPicker";
import ClientContactActions from "@/components/event-v2/ClientContactActions";
import { displayPhone } from "@/lib/phone";

export type EventClientCard = {
  eventClientId: string;
  role: string;
  isPrimary: boolean;
  isContractHolder: boolean;
  client: {
    id: string;
    first_name: string;
    last_name: string;
    cell_phone: string | null;
    email: string | null;
    mailing_address: string | null;
  };
  conversationId: string | null;
  notes: Array<{ id: string; body: string; created_at: string; author_name?: string | null }>;
  actions: ReactNode;
  addNote: (formData: FormData) => Promise<void>;
};

/**
 * v2 Client tab: contact cards with Call / Text / Email (Text & Email open a
 * confirm composer), formatted phones, client notes. App access and demo mode
 * live on Planning, not here.
 */
export default function EventClientTab({
  eventId,
  cards,
  attachExisting,
  createAndAttach,
}: {
  eventId: string;
  cards: EventClientCard[];
  attachExisting: (formData: FormData) => Promise<void>;
  createAndAttach: (formData: FormData) => Promise<void>;
}) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {cards.map((ec) => {
        const c = ec.client;
        return (
          <div key={ec.eventClientId} className={`card min-w-0 p-4 sm:p-5 ${ec.isPrimary ? "ring-1 ring-brand-light/40" : ""}`}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-zinc-900 dark:text-white">
                  <Link href={`/clients/${c.id}`} className="hover:text-brand hover:underline dark:text-brand-lighter">
                    {c.first_name} {c.last_name}
                  </Link>
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-black/[0.07] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700 dark:bg-white/10 dark:text-zinc-300">
                    {ec.role}
                  </span>
                  {ec.isPrimary && (
                    <span className="rounded bg-gradient-to-r from-brand to-brand-light px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                      Primary
                    </span>
                  )}
                  {ec.isContractHolder && (
                    <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                      Contract Holder
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2 text-xs">{ec.actions}</div>
            </div>

            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-zinc-500">Cell</dt>
                <dd className="text-right font-medium text-zinc-800 dark:text-zinc-200">
                  {displayPhone(c.cell_phone) || "—"}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-zinc-500">Email</dt>
                <dd className="break-all text-right">{c.email || "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-zinc-500">Address</dt>
                <dd className="text-right">{c.mailing_address || "—"}</dd>
              </div>
            </dl>

            <ClientContactActions
              eventId={eventId}
              clientId={c.id}
              firstName={c.first_name}
              phone={c.cell_phone}
              email={c.email}
              conversationId={ec.conversationId}
            />

            <h3 className="label-xs mt-4">Client notes</h3>
            <form action={ec.addNote} className="mb-2 flex gap-2">
              <input name="body" placeholder={`Note about ${c.first_name}…`} className="input min-h-11 w-full py-2 text-sm" />
              <SaveButton className="btn-ghost min-h-11 px-3 text-xs" savedLabel="Added">
                Add
              </SaveButton>
            </form>
            <ul className="space-y-1.5">
              {ec.notes.map((n) => (
                <li key={n.id} className="rounded-lg bg-black/[0.04] p-2 text-xs dark:bg-white/[0.05]">
                  <span className="text-zinc-700 dark:text-zinc-300">{n.body}</span>
                  <div className="mt-0.5 text-[10px] text-zinc-400 dark:text-zinc-600">
                    {n.author_name ?? "unknown"} · {new Date(n.created_at).toLocaleString()}
                  </div>
                </li>
              ))}
              {ec.notes.length === 0 && (
                <li className="text-xs text-zinc-400 dark:text-zinc-600">
                  No notes yet. Example: &quot;Mentioned she hates country music.&quot;
                </li>
              )}
            </ul>
          </div>
        );
      })}

      {cards.length === 0 && (
        <div className="card p-5">
          <p className="text-sm text-zinc-500">No clients on this event yet. Add one below.</p>
        </div>
      )}

      <div className="card p-4 sm:p-5 lg:col-start-1">
        <h2 className="card-title">Add client to event</h2>
        <ClientPicker attachExisting={attachExisting} createAndAttach={createAndAttach} />
        <p className="mt-3 text-xs text-zinc-500">
          The primary client is the contract holder. There must always be at least one client on the event.
        </p>
      </div>
    </div>
  );
}
