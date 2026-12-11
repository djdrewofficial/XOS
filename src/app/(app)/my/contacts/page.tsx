import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { loadStaffContacts } from "@/lib/staffContactsLoader";
import {
  contactDisplayName,
  isPlannerRole,
  parseStaffContactsWhen,
  type StaffContactsWhen,
} from "@/lib/staffContacts";

export const dynamic = "force-dynamic";

const tel = (p: string | null | undefined) => (p ? `tel:${p.replace(/[^\d+]/g, "")}` : undefined);

const fmtDate = (iso: string | null) => {
  if (!iso) return "Date TBD";
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

function WhenLink({
  when,
  current,
  label,
}: {
  when: StaffContactsWhen;
  current: StaffContactsWhen;
  label: string;
}) {
  const active = when === current;
  const href = when === "all" ? "/my/contacts" : `/my/contacts?when=${when}`;
  return (
    <Link
      href={href}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
        active
          ? "bg-brand text-white"
          : "bg-black/[0.04] text-zinc-600 hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-zinc-300 dark:hover:bg-white/[0.1]"
      }`}
    >
      {label}
    </Link>
  );
}

export default async function MyContactsPage({
  searchParams,
}: {
  searchParams: Promise<{ when?: string }>;
}) {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">My Contacts</h1>
        <p className="card p-5 text-sm text-zinc-500">
          Your login isn&apos;t linked to a staff profile, so event contacts aren&apos;t available
          here.
        </p>
      </div>
    );
  }

  const when = parseStaffContactsWhen((await searchParams).when);
  const data = await loadStaffContacts(supabase, me, when);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">My Contacts</h1>
          <p className="mt-1 text-sm text-zinc-500">
            People on events you&apos;re assigned to — couple, planners, and other event contacts.
            Read-only. No full client list.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <WhenLink when="all" current={when} label="All" />
          <WhenLink when="upcoming" current={when} label="Upcoming" />
          <WhenLink when="past" current={when} label="Past" />
        </div>
      </div>

      {data.empty ? (
        <div className="card p-6 text-sm text-zinc-500">
          {when === "upcoming"
            ? "No contacts on your upcoming assigned events."
            : when === "past"
              ? "No contacts on your past assigned events."
              : "No contacts yet. When you're assigned to an event, its clients and planners show up here."}
        </div>
      ) : (
        <div className="space-y-6">
          <p className="text-xs text-zinc-400">
            {data.totalContacts} contact{data.totalContacts === 1 ? "" : "s"} · {data.groups.length}{" "}
            event{data.groups.length === 1 ? "" : "s"}
          </p>
          {data.groups.map((g) => (
            <section key={g.eventId} className="card overflow-hidden">
              <div className="border-b border-zinc-100 px-4 py-3 dark:border-white/[0.06]">
                <Link
                  href={`/events/${g.eventId}?tab=client`}
                  className="font-semibold text-zinc-900 hover:text-brand dark:text-white"
                >
                  {g.eventName || "(unnamed event)"}
                </Link>
                <p className="text-xs text-zinc-500">{fmtDate(g.eventDate)}</p>
              </div>
              <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {g.contacts.map((c) => (
                  <li key={c.eventClientId} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-zinc-900 dark:text-white">
                          {contactDisplayName(c)}
                        </span>
                        {c.isPrimary && (
                          <span className="chip bg-brand/10 text-brand dark:text-brand-lighter">Primary</span>
                        )}
                        {c.role && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              isPlannerRole(c.role)
                                ? "bg-sky-500/15 text-sky-800 dark:text-sky-200"
                                : "bg-black/[0.06] text-zinc-600 dark:bg-white/10 dark:text-zinc-300"
                            }`}
                          >
                            {c.role}
                          </span>
                        )}
                      </div>
                      {c.organization && (
                        <p className="mt-0.5 text-xs text-zinc-500">{c.organization}</p>
                      )}
                    </div>
                    <dl className="text-right text-sm">
                      <div>
                        {c.cellPhone ? (
                          <a href={tel(c.cellPhone)} className="text-brand hover:underline">
                            {c.cellPhone}
                          </a>
                        ) : (
                          <span className="text-zinc-400">No phone</span>
                        )}
                      </div>
                      <div>
                        {c.email ? (
                          <a href={`mailto:${c.email}`} className="text-brand hover:underline">
                            {c.email}
                          </a>
                        ) : (
                          <span className="text-zinc-400">No email</span>
                        )}
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <p className="text-xs text-zinc-400">
                Money stays hidden here — no balances or payments.{" "}
        <Link href="/events" className="hover:underline">
          My events →
        </Link>
      </p>
    </div>
  );
}
