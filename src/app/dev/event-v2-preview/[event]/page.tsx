import { notFound } from "next/navigation";
import EventDateBadge from "@/components/EventDateBadge";
import CopyPaymentLink from "@/components/CopyPaymentLink";
import EventTabsV2, { type EventV2TabSpec } from "@/components/event-v2/EventTabsV2";
import EventOverviewTab from "@/components/event-v2/EventOverviewTab";
import EventMoneyTab, { RecordVenueCheckButton } from "@/components/event-v2/EventMoneyTab";
import EventClientTab from "@/components/event-v2/EventClientTab";
import EventPlanningTab from "@/components/event-v2/EventPlanningTab";
import EventCrewGearTab from "@/components/event-v2/EventCrewGearTab";
import EventFilesTab from "@/components/event-v2/EventFilesTab";
import EventActivityTab from "@/components/event-v2/EventActivityTab";
import PhoneQuickActions from "@/components/event-v2/PhoneQuickActions";
import { stageTrackerStates } from "@/lib/workflows";
import { EVENT_V2_TAB_ORDER, resolveEventV2Tab, type EventV2Tab } from "@/lib/eventPageV2/tabs";
import { isPreviewEventKey, PREVIEW_EVENTS, TODAY_YMD, type PreviewEvent } from "../fixtures";

export const dynamic = "force-dynamic";

async function noopAction(_formData?: FormData) {
  "use server";
}

async function noopNote(_noteId: string, _formData?: FormData) {
  "use server";
}

async function noopId(_id: string) {
  "use server";
}

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  const d = new Date(2000, 0, 1, h, m);
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function PreviewChrome({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div className="flex min-h-screen bg-[var(--background)]">
      <aside className="hidden w-56 shrink-0 border-r border-zinc-200 bg-white p-4 md:block dark:border-white/10 dark:bg-[#0b0913]">
        <div className="mb-6 text-sm font-black tracking-wide text-brand">XOS</div>
        <nav className="space-y-1 text-sm">
          <div className="rounded-lg bg-brand/10 px-3 py-2 font-semibold text-brand">Events</div>
          <div className="px-3 py-2 text-zinc-500">Clients</div>
          <div className="px-3 py-2 text-zinc-500">Inbox</div>
          <div className="px-3 py-2 text-zinc-500">Settings</div>
        </nav>
        <p className="mt-8 text-[10px] leading-snug text-zinc-400">{label}</p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-zinc-200 bg-white/90 px-4 backdrop-blur md:px-6 dark:border-white/10 dark:bg-[#0b0913]/90">
          <div className="h-8 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 text-xs text-zinc-400 md:max-w-md dark:border-white/10 dark:bg-white/5">
            <span className="px-3 leading-8">Search…</span>
          </div>
          <div className="flex size-8 items-center justify-center rounded-full bg-brand/15 text-xs font-bold text-brand">
            DS
          </div>
        </header>
        <main className="min-w-0 flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}

function ClassicEventPage({ event }: { event: PreviewEvent }) {
  const dateObj = new Date(`${event.eventDate}T12:00:00`);
  const dateLong = dateObj.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const tabs = ["Client", "Details", "Booking", "Financials", "Staff", "Vendors", "Logistics", "Documents", "Comms", "Notes"];
  return (
    <div className="max-w-[1700px]" data-preview-shell="classic">
      <div className="sticky top-14 z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white/85 px-4 pt-4 pb-3 backdrop-blur-xl md:-mx-6 md:-mt-6 md:px-6 dark:border-white/[0.08]">
        <div className="flex flex-wrap items-center gap-4">
          <EventDateBadge date={event.eventDate} events={[]} currentEventId={event.id} />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold text-zinc-900 dark:text-white">
              {event.name}
              <span className="ml-2 text-xs font-semibold text-zinc-400">#{event.number}</span>
            </h1>
            <p className="text-xs text-zinc-500">
              Event Date: <span className="text-zinc-700 dark:text-zinc-300">{dateLong}</span>
            </p>
            <p className="text-xs text-zinc-500">
              Client:{" "}
              <span className="text-zinc-700 dark:text-zinc-300">
                {event.client.first} {event.client.last}
              </span>
            </p>
            <p className="text-xs text-zinc-500">
              Venue:{" "}
              <span className="text-zinc-700 dark:text-zinc-300">
                {event.venueName}, {event.venueCity}
              </span>
            </p>
          </div>
        </div>
        <div className="mt-3 flex gap-1 overflow-x-auto border-t border-zinc-100 pt-2 dark:border-white/10">
          {tabs.map((t, i) => (
            <span
              key={t}
              className={`relative shrink-0 px-3 py-2 text-sm font-semibold ${
                i === 3 ? "text-brand" : "text-zinc-500"
              }`}
            >
              {t}
              {i === 3 && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-brand" />}
            </span>
          ))}
        </div>
      </div>
      <div className="card space-y-4 p-5" data-preview-panel="classic-financials">
        <h2 className="card-title">Financials (classic)</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-semibold uppercase text-zinc-500">Total</div>
            <div className="text-xl font-bold">${event.totals.total.toLocaleString()}</div>
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase text-zinc-500">Collected</div>
            <div className="text-xl font-bold text-emerald-600">${event.totals.collected.toLocaleString()}</div>
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase text-zinc-500">Balance due</div>
            <div className="text-xl font-bold text-amber-600">${event.totals.balance.toLocaleString()}</div>
          </div>
        </div>
        <CopyPaymentLink url={event.payUrl} closed={event.payLinkClosed} />
        <p className="text-sm text-zinc-500">
          Package: {event.packageName}. Deposit paid; balance still due. Classic tab strip for comparison with
          event page v2.
        </p>
      </div>
    </div>
  );
}

function V2EventPage({ event, activeTab }: { event: PreviewEvent; activeTab: EventV2Tab }) {
  const dateObj = new Date(`${event.eventDate}T12:00:00`);
  const dateLong = dateObj.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const timesLabel = [
    event.setupTime ? `Setup ${fmtTime(event.setupTime)}` : null,
    `${fmtTime(event.startTime)} – ${fmtTime(event.endTime)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const venueLabel = `${event.venueName} · ${event.venueCity}, ${event.venueState}`;
  const headerMeta = [timesLabel, venueLabel, `${event.guestCount} guests`];
  const currentStage = event.stages.find((s) => s.id === event.currentStageId) ?? event.stages[2];
  const stageItems = stageTrackerStates(event.stages, currentStage);
  const basePath = `/dev/event-v2-preview/${event.key}`;

  const overview = (
    <div className="space-y-5" data-preview-panel="overview">
      <EventOverviewTab
        eventId={event.id}
        workflowEnabled
        stageItems={stageItems}
        stageNotes={{ [event.currentStageId]: "Current" }}
        nextStep={{
          stage: currentStage,
          stageIndex: Math.max(0, event.stages.findIndex((s) => s.id === event.currentStageId)),
          stageCount: event.stages.length,
          steps: event.steps,
          eventDate: event.eventDate,
          todayYmd: TODAY_YMD,
          headline: event.headline,
          subhead: event.subhead,
          // Crew-send helpers render on Crew & Gear, not Overview / header.
          primaryHelper:
            event.primaryHelper?.title === "Employee Event Details" ||
            event.primaryHelper?.button_text?.toLowerCase().includes("crew")
              ? null
              : event.primaryHelper,
        }}
        showLegacyChecklist={false}
        legacyChecklist={null}
        keyFacts={{
          when: [dateLong, timesLabel].filter(Boolean).join(" · "),
          where: event.venueName,
          whereDetail: `${event.venueAddress}, ${event.venueCity}, ${event.venueState}`,
          guests: `${event.guestCount} guests`,
          eventType: event.eventType,
          packageName: event.packageName,
          addons: event.addons,
          clientName: `${event.client.first} ${event.client.last}`,
          clientOrg: event.client.org ?? null,
          clientPhone: event.client.phone,
          clientEmail: event.client.email,
          clientId: event.client.id,
          salesperson: event.salesperson,
          source: event.source,
        }}
        editDrawer={{
          saveDetails: noopAction,
          saveDates: noopAction,
          fields: {
            name: event.name,
            event_type_id: "type-wedding",
            event_date: event.eventDate,
            setup_time: event.setupTime,
            start_time: event.startTime,
            end_time: event.endTime,
            guest_count: event.guestCount,
            venue_id: "venue-1",
          },
          bookingDates: [
            { name: "initial_contact_date", label: "Initial contact", value: event.timeline[0]?.date ?? null },
            { name: "contract_sent_date", label: "Contract sent", value: event.timeline[2]?.date ?? null },
            { name: "contract_due_date", label: "Contract due", value: null },
            { name: "booked_date", label: "Date booked", value: event.timeline[4]?.date ?? null },
          ],
          venue: { id: "venue-1", name: event.venueName },
          eventTypes: [{ id: "type-wedding", name: "Wedding" }],
        }}
        moneySummary={event.moneySummary}
        crew={event.crew}
        timeline={event.timeline}
        recentActivity={event.recentActivity}
        activityHref={`${basePath}?tab=activity`}
        pinnedImportNote={null}
        notes={event.notes}
        addNote={noopAction}
        updateNote={noopNote}
        deleteNote={noopId}
      />
    </div>
  );

  const money = (
    <div className="space-y-5" data-preview-panel="money">
      <CopyPaymentLink url={event.payUrl} closed={event.payLinkClosed} />
      {event.venueBilled && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          Venue-paid event
        </p>
      )}
      <EventMoneyTab
        totals={event.totals}
        pkg={event.pkg}
        boxes={event.boxes}
        emptyBoxes={[]}
        payments={event.payments}
        profit={event.profit}
        canEdit
        canRecordVenueCheck={event.canRecordVenueCheck}
        catalogAddons={[{ id: "ad1", name: "LED Dance Floor", default_price: 2100 }]}
        packagesList={[{ id: event.pkg.id ?? "pkg", name: event.pkg.name ?? "Package", default_price: event.pkg.price }]}
        eventId={event.id}
        currentPackageId={event.pkg.id}
        addAddonAction={noopAction}
        packageDescription={
          event.pkg.name
            ? `Professional DJ/MC coverage for ${event.pkg.hours ?? 5} hours.\nIncludes sound system, wireless mics, and basic dance-floor lighting.`
            : null
        }
        packageDescriptionEditor={
          <details>
            <summary className="cursor-pointer font-semibold text-brand hover:underline dark:text-brand-lighter">
              Edit description
            </summary>
            <p className="mt-1 text-[11px] text-zinc-400">Preview only — edits are disabled here.</p>
          </details>
        }
        addPaymentForm={
          <form className="mb-3 flex flex-wrap items-end gap-2">
            <input type="number" placeholder="Amount" className="input w-28" readOnly />
            <select className="input w-36" disabled defaultValue="Zelle">
              <option>Zelle</option>
            </select>
            <button type="button" className="btn-ghost px-4 py-2 text-xs">
              Add Payment
            </button>
          </form>
        }
        recordVenueCheckForm={
          event.canRecordVenueCheck ? (
            <RecordVenueCheckButton action={noopAction} partnerId="partner-villa" defaultAmount={2450} />
          ) : null
        }
        expensesBlock={
          <div className="card p-4">
            <h2 className="card-title">Event expenses</h2>
            <p className="text-sm text-zinc-500">None logged</p>
          </div>
        }
        tripsBlock={
          <div className="card p-4">
            <h2 className="card-title">Trip tracker</h2>
            <p className="text-sm text-zinc-500">None logged</p>
          </div>
        }
        scheduleBlock={
          event.venueBilled ? (
            <p className="text-xs text-zinc-500">
              Venue-paid event: Xpress does not collect a client payment schedule, and receipts are not emailed.
            </p>
          ) : (
            <div className="card p-4">
              <h2 className="card-title">Payment schedule</h2>
              <ul className="space-y-2 text-sm">
                <li className="flex justify-between">
                  <span>Deposit</span>
                  <span className="font-semibold text-emerald-600">${event.totals.collected.toLocaleString()} paid</span>
                </li>
                <li className="flex justify-between">
                  <span>Balance</span>
                  <span className="font-semibold text-amber-700">${event.totals.balance.toLocaleString()} due</span>
                </li>
              </ul>
            </div>
          )
        }
      />
    </div>
  );

  const client = (
    <div data-preview-panel="client">
      <EventClientTab
        eventId={event.id}
        cards={[
          {
            eventClientId: "ec1",
            role: "Bride",
            isPrimary: true,
            isContractHolder: true,
            client: {
              id: event.client.id,
              first_name: event.client.first,
              last_name: event.client.last,
              cell_phone: event.client.phone,
              email: event.client.email,
              mailing_address: null,
            },
            conversationId: null,
            notes: [],
            actions: null,
            addNote: noopAction,
          },
        ]}
        attachExisting={noopAction}
        createAndAttach={noopAction}
      />
    </div>
  );

  const planning = (
    <div data-preview-panel="planning">
      <EventPlanningTab
        eventId={event.id}
        source="xos"
        canEdit
        canManageAppAccess
        readiness={[
          { id: "grand_entrance", label: "Grand entrance set", done: false, href: { kind: "tab", tab: "planning" } },
          { id: "first_dance", label: "First dance song", done: false, href: { kind: "tab", tab: "planning" } },
          { id: "special_dances", label: "Special dances confirmed", done: true, href: { kind: "tab", tab: "planning" } },
        ]}
        dayOf={[
          {
            id: "d1",
            title: "Grand entrance",
            time: "18:45",
            notes: null,
            songs: [{ title: "Can't Stop the Feeling", artist: "Justin Timberlake" }],
          },
        ]}
        crew={event.crew.map((c) => ({
          role: c.role ?? "Staff",
          employee: {
            first_name: c.name.split(" ")[0] ?? c.name,
            last_name: c.name.split(" ").slice(1).join(" ") || "",
            stage_name: null,
          },
        }))}
        snapshot={{ packageName: event.packageName, addons: event.addons.map((a) => ({ name: a, qty: 1 })) }}
        sourceTools={<p className="text-sm text-zinc-500">Xpress planner tools (preview)</p>}
        doNotPlay={<p className="text-sm text-zinc-500">No do-not-play list yet.</p>}
        runOfShow={<p className="text-sm text-zinc-500">Run of show not started.</p>}
        otherSourceLink={<span className="text-xs text-zinc-400">Switch to Vibo</span>}
        appAccess={{
          needsSetup: false,
          loadError: null,
          members: [],
          invites: [],
          maskedLinks: [],
          linksNeedSetup: false,
          linksError: null,
          demoMode: false,
        }}
        guestReports={null}
        planningCall={null}
        internalNotes={
          <ul className="space-y-2 text-sm">
            {event.notes.map((n) => (
              <li key={n.id} className="rounded-lg border border-zinc-100 p-3 dark:border-white/10">
                {n.body}
              </li>
            ))}
          </ul>
        }
      />
    </div>
  );

  const crew = (
    <div data-preview-panel="crew">
      <EventCrewGearTab
        eventId={event.id}
        eventDate={event.eventDate}
        categories={[{ id: "cat-dj", name: "DJ / MC", slug: "dj", sort_order: 1 }]}
        staff={event.crew.map((c) => ({
          id: c.id,
          role: c.role,
          notified_at: c.notified_at,
          confirmed_at: c.confirmed_at,
          employee: {
            first_name: c.name.split(" ")[0] ?? c.name,
            last_name: c.name.split(" ").slice(1).join(" ") || "",
            stage_name: null,
          },
          service_category_id: "cat-dj",
        }))}
        employees={[]}
        freeStaff={[]}
        packageItems={[
          { id: "pi1", name: "Lead DJ", needed_role: "DJ", service_category_id: "cat-dj" },
        ]}
        gearTypes={[{ id: "gt1", name: "Main speaker case", unit: "case", service_category_id: "cat-dj" }]}
        requirements={[
          {
            id: "req1",
            gear_type_id: "gt1",
            quantity: 1,
            service_category_id: "cat-dj",
            source: "package",
            venue_provides: false,
          },
        ]}
        equipment={[]}
        systemsForPicker={[]}
        casesOnDate={[]}
        checkoutFlags={[]}
        vendors={[]}
        logisticsNotes={[]}
        venueBlock={
          <div className="card p-4 text-sm">
            <div className="font-semibold">{event.venueName}</div>
            <div className="text-zinc-500">
              {event.venueAddress}, {event.venueCity}, {event.venueState}
            </div>
          </div>
        }
        punchesByStaff={{}}
        canEditPunches={false}
        canViewWages
        canOverrideCases={false}
        shortages={[{ name: "Main speaker case", short_by: 1, needed: 1, capacity: 0 }]}
        overdueOnEvent={[]}
        gearReady
        equipmentChecklist={<p className="text-sm text-zinc-500">Classic equipment checklist (preview).</p>}
        crewHelper={
          event.primaryHelper?.title === "Employee Event Details" ||
          event.primaryHelper?.id === "h-crew"
            ? event.primaryHelper
            : { id: "h-crew", button_text: "Employee event details", title: "Employee Event Details" }
        }
      />
    </div>
  );

  const messages = (
    <div className="space-y-5" data-preview-panel="messages">
      <div className="card p-5">
        <h2 className="card-title">Auto messages</h2>
        <p className="text-sm text-zinc-500">On for this event. Scheduled emails and texts will send on time.</p>
        <span className="mt-3 inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
          Auto messages on
        </span>
      </div>
      <div className="card p-5">
        <h2 className="card-title">Client thread</h2>
        <p className="text-sm text-zinc-500">
          No SMS thread for {event.client.first} yet. Start one from the inbox or the + chip on a live event.
        </p>
      </div>
    </div>
  );

  const files = (
    <div data-preview-panel="files">
      <EventFilesTab
        eventId={event.id}
        contractStatus={{
          quoteSent: event.timeline[1]?.date ?? null,
          contractSent: event.timeline[2]?.date ?? null,
          contractSigned: event.timeline[3]?.date ?? null,
          contractDue: null,
          latestDocStatus: "signed",
        }}
        docs={[
          {
            id: "doc1",
            title: "Booking Agreement",
            status: "signed",
            created_at: `${event.timeline[3]?.date ?? "2026-09-01"}T12:00:00Z`,
            signed_at: `${event.timeline[3]?.date ?? "2026-09-01"}T18:00:00Z`,
            signer_name: `${event.client.first} ${event.client.last}`,
            visible_to_client: true,
            access_token: "demo-token",
          },
        ]}
        docTemplates={[{ id: "t1", name: "Booking Agreement", doc_type: "contract" }]}
        viewsByDoc={new Map()}
        fileLabels={[]}
        files={[]}
        contractNotes={[]}
        addContractNote={noopAction}
        updateNote={noopNote}
        deleteNote={noopId}
        links={{ vibo_link: "", gdrive_timeline: "", gdrive_folder: "", photobooth_gallery: "" }}
        saveLinks={noopAction}
      />
    </div>
  );

  const activity = (
    <div data-preview-panel="activity">
      <EventActivityTab
        logs={event.recentActivity}
        actors={[...new Set(event.recentActivity.map((a) => a.actor))]}
        filter={{ who: "", what: "", when: "", page: 1 }}
        total={event.recentActivity.length}
        basePath={basePath}
        timeZone="America/New_York"
      />
    </div>
  );

  const contentByTab: Record<Exclude<EventV2Tab, "photobooth">, React.ReactNode> = {
    overview,
    client,
    money,
    crew,
    planning,
    messages,
    files,
    activity,
  };

  const tabSpecs: EventV2TabSpec[] = EVENT_V2_TAB_ORDER.map((id) => ({
    id,
    content: contentByTab[id],
    badge: event.badges[id],
  }));

  return (
    <div className="max-w-[1700px]" data-preview-shell="v2">
      <div className="z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white px-4 pt-4 pb-3 md:sticky md:top-14 md:-mx-6 md:-mt-6 md:px-6 dark:border-white/[0.08] dark:bg-[#0b0913]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <EventDateBadge date={event.eventDate} events={[]} currentEventId={event.id} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="min-w-0 truncate text-lg font-bold text-zinc-900 dark:text-white">
                  {event.name}
                  <span className="ml-2 text-xs font-semibold text-zinc-400">#{event.number}</span>
                </h1>
                <span
                  className="status-chip px-2.5 py-1 text-xs"
                  style={{ backgroundColor: event.status.color, color: event.status.text_color }}
                >
                  {event.status.name}
                </span>
                <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                  Auto messages on
                </span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-500">
                <span className="text-zinc-700 dark:text-zinc-300">{dateLong}</span>
                {headerMeta.map((m) => (
                  <span key={m}>
                    {" · "}
                    {m}
                  </span>
                ))}
              </p>
              <PhoneQuickActions phone={event.client.phone} directionsUrl={null} />
            </div>
          </div>
          <div className="hidden shrink-0 gap-2 md:flex">
            {event.primaryHelper &&
              event.primaryHelper.title !== "Employee Event Details" &&
              event.primaryHelper.id !== "h-crew" && (
              <button type="button" className="btn-primary px-4 py-2 text-sm">
                {event.primaryHelper.button_text}
              </button>
            )}
            <button type="button" className="btn-ghost px-4 py-2 text-sm">
              Actions ▾
            </button>
          </div>
        </div>
      </div>

      <EventTabsV2 tabs={tabSpecs} active={activeTab} basePath={basePath} />

      <div className="fixed inset-x-0 bottom-0 z-40 flex gap-2 border-t border-zinc-200 bg-white p-3 md:hidden dark:border-white/10 dark:bg-[#0b0913]">
        {event.primaryHelper &&
          event.primaryHelper.title !== "Employee Event Details" &&
          event.primaryHelper.id !== "h-crew" && (
          <button type="button" className="btn-primary min-w-0 flex-1 py-2.5 text-sm">
            {event.primaryHelper.button_text}
          </button>
        )}
        <button
          type="button"
          className={`btn-ghost py-2.5 text-sm ${
            event.primaryHelper &&
            event.primaryHelper.title !== "Employee Event Details" &&
            event.primaryHelper.id !== "h-crew"
              ? "px-4"
              : "flex-1"
          }`}
        >
          Actions ▾
        </button>
      </div>
      <div className="h-20 md:hidden" aria-hidden />
    </div>
  );
}

export default async function EventV2PreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ event: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.EVENT_PAGE_V2_PREVIEW !== "1") notFound();

  const { event: eventKey } = await params;
  if (!isPreviewEventKey(eventKey)) notFound();
  const event = PREVIEW_EVENTS[eventKey];
  const sp = await searchParams;
  const classic = sp.classic === "1" || sp.classic === "true";
  const tabRaw = typeof sp.tab === "string" ? sp.tab : "overview";
  const activeTab = resolveEventV2Tab(tabRaw);

  const label = classic
    ? `Classic (flag off) · ${event.key}`
    : `Event page v2 preview · ${event.key} · ${activeTab} · fixtures ${TODAY_YMD}`;

  return (
    <PreviewChrome label={label}>
      {classic ? <ClassicEventPage event={event} /> : <V2EventPage event={event} activeTab={activeTab} />}
    </PreviewChrome>
  );
}
