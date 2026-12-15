import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { money, eventTotal, type XEvent, type ScheduledPayment, type Payment, type Employee } from "@/lib/types";
import InviteToXosButton from "@/components/InviteToXosButton";
import EventAppAccess, { type AppInviteCard, type AppMemberCard } from "@/components/EventAppAccess";
import EventDemoMode, { DemoModeBanner } from "@/components/EventDemoMode";
import NoteItem from "@/components/NoteItem";
import {
  addPayment,
  recordVenueCheckForEvent,
  confirmPayment,
  updatePayment,
  removePayment,
  restorePayment,
  addScheduledPayments,
  addEventNote,
  addContractNote,
  updateEventNote,
  deleteEventNote,
  addEventClient,
  createClientAndAttach,
  removeEventClient,
  setPrimaryEventClient,
  toggleContractHolder,
  inviteEventClientToXos,
  addClientNote,
  updateBookingInfo,
  updateBookingDates,
  addCustomDateField,
  addEventAddon,
  removeEventAddon,
  updateEventAddon,
  updateEventPackageDescription,
  addExpense,
  deleteExpense,
  addTrip,
  deleteTrip,
  updateEventDetails,
  updateEventVenue,
  updateEventLinks,
  setEventPlanningTemplate,
  updateEventFinancials,
  addEventVendor,
  removeEventVendor,
  addEventEquipment,
  removeEventEquipment,
  toggleEquipmentPacked,
  markEquipment,
  updateEquipmentNotes,
  addLogisticsNote,
  updateBillingTerms,
  deleteEvent,
  archiveEvent,
  unarchiveEvent,
  setEventCommsPaused,
  uploadEventFileForm,
} from "../actions";
import { generateDocument, setDocumentVisibility } from "@/app/(app)/documents/actions";
import InlineEditCard, { type InlineField } from "@/components/InlineEditCard";
import ChangePackageDialog from "@/components/ChangePackageDialog";
import { catalogOvertimeHourly, effectiveOvertimeHourly } from "@/lib/eventFinancials";
import EventFilesSection from "@/components/EventFilesSection";
import SpotifyExport from "@/components/SpotifyExport";
import { DoNotPlayPanel, EventPlaylistsPanel, EventSectionNotes } from "@/components/planner/SectionMomentNotes";
import { isDoNotPlaySectionTitle } from "@/lib/planningNotes";
import { isMusicTabPlaylistRow } from "@/lib/planningPlaylists";
import { getSpotifyConnection } from "@/lib/spotifyAuth";
import ConfirmCodeButton from "@/components/ConfirmCodeButton";
import ClientPicker from "@/components/ClientPicker";
import BookingInfoEditor from "@/components/BookingInfoEditor";
import AddonPicker from "@/components/AddonPicker";
import EventVenueEditor from "@/components/EventVenueEditor";
import BookingHelperBar from "@/components/BookingHelperBar";
import ScheduleRebalance from "@/components/ScheduleRebalance";
import { splitSchedule, type SchedRow } from "@/lib/scheduleLock";
import { eventWithinDays } from "@/lib/paymentSchedule";
import StaffSection from "@/components/StaffSection";
import EventCrewGearTab from "@/components/event-v2/EventCrewGearTab";
import UrlTabs from "@/components/UrlTabs";
import {
  canViewCrewWages,
  gateStaffWagesForViewer,
  stripEmployeePay,
  EVENT_STAFF_SELECT_WITH_WAGES,
  staffFreeOnDate,
  isGearCaseOverdue,
} from "@/lib/crewGear";
import EventModerationPanel from "@/components/EventModerationPanel";
import SaveButton from "@/components/SaveButton";
import EntityPicker from "@/components/EntityPicker";
import EventComms, { type EventThread, type StartableClient } from "@/components/EventComms";
import ScheduledComms from "@/components/ScheduledComms";
import EventAppNotifications from "@/components/EventAppNotifications";
import {
  SCHEDULE_RUN_COLUMNS,
  SCHEDULE_TEMPLATE_COLUMNS,
  buildScheduledComms,
  mapRun,
  mapTemplate,
  type DirectoryPerson,
  type DirectoryStaff,
  type DirectoryVendor,
  type RunRow,
  type ScheduleEventFacts,
  type ScheduleTemplate,
  type TemplateRow,
} from "@/lib/scheduledComms";
import EventFireflies, { type FFMeeting, type FFSuggestion } from "@/components/EventFireflies";
import { firefliesConfigured } from "@/lib/fireflies";
import { moduleAccess, getMe } from "@/lib/auth";
import { resolveEventSource } from "@/lib/eventSource";
import { helperAllowed } from "@/lib/helperAccess";
import type { ConvRow } from "@/components/InboxShell";
import SigningChecklist from "@/components/SigningChecklist";
import StageTracker from "@/components/workflows/StageTracker";
import NextStepCard from "@/components/workflows/NextStepCard";
import CopyProposalLink from "@/components/CopyProposalLink";
import CopyPaymentLink from "@/components/CopyPaymentLink";
import { resolveRequiredFields, getMissingSigningFields, eventFinancialsHidden } from "@/lib/signingRequirements";
import { displayPhone } from "@/lib/phone";
import { buildPayUrl } from "@/lib/payLink";
import { eventDateIsPast } from "@/lib/payer/visibility";
import { loadEventsByDate } from "@/lib/calendarEvents";
import EventDateBadge from "@/components/EventDateBadge";
import { summarizeHelperActions, type HelperAction } from "@/lib/helperSummary";
import { resolveUserNames } from "@/lib/planning";
import { loadsOnTab } from "@/lib/eventTabData";
import { resolveEventV2Tab, type EventV2Tab } from "@/lib/eventPageV2/tabs";
import { isEventPageV2ColumnMissing, readEventPageV2Flag } from "@/lib/eventPageV2/flag";
import { badgeCountsForOpenSteps } from "@/lib/eventPageV2/badges";
import { isCrewSendHelper, statusAutomationNames } from "@/lib/eventPageV2/helpers";
import EventTabsV2, { type EventV2TabSpec } from "@/components/event-v2/EventTabsV2";
import EventOverviewTab from "@/components/event-v2/EventOverviewTab";
import EventActivityTab from "@/components/event-v2/EventActivityTab";
import EventClientTab from "@/components/event-v2/EventClientTab";
import EventMessagesTab from "@/components/event-v2/EventMessagesTab";
import EventFilesTab from "@/components/event-v2/EventFilesTab";
import PhoneQuickActions from "@/components/event-v2/PhoneQuickActions";
import { visibleInviteStatus } from "@/lib/eventAccess";
import { isMissingRelation, loadCoupleLastActive, loadJoinLinks } from "@/lib/eventAccessServer";
import { loadWorkflowBundleForEvent } from "@/lib/workflows/loadForEvent";
import { nextStepPresentation, stageTrackerStates, todayYmdInTz } from "@/lib/workflows";
import { loadEventPayerMoney } from "@/lib/payer/eventMoneyServer";
import { partnerForVenue } from "@/lib/payer/resolve";
import PayerBalanceStrip, { PayerTag } from "@/components/payer/PayerBalanceStrip";
import EventMoneyTab, { RecordVenueCheckButton } from "@/components/event-v2/EventMoneyTab";
import EventPlanningTab from "@/components/event-v2/EventPlanningTab";
import { canViewEventProfit } from "@/lib/serviceBoxes";
import { buildMoneyTabModel } from "@/lib/serviceBoxes/buildMoneyTab";
import type { PackageItemRow, ServiceCategory } from "@/lib/serviceBoxes/types";
import { resolvePlanningSource } from "@/lib/eventPageV2/planningSource";
import {
  buildDayOfPreview,
  buildReadinessChecklist,
  readinessIsClean,
  readinessOpenCount,
} from "@/lib/eventPageV2/readiness";
import { planningAccessFor } from "@/lib/eventPageV2/planningPermissions";
import { maskJoinLink } from "@/lib/eventPageV2/joinLinks";
import { staffDisplayName } from "@/lib/staffDisplayName";
import {
  activityIlikePattern,
  activityRange,
  activityWhenRange,
  clampActivityPage,
  parseActivityFilter,
  type ActivityFilter,
} from "@/lib/eventPageV2/activity";
import { mapsSearchUrl } from "@/lib/staffHome";
import FieldStaffEventPage from "./FieldStaffEventPage";

export const dynamic = "force-dynamic";

// Classic columns stay exactly as before 00264; v2 adds the gear-by-case ones.
const EVENT_EQUIPMENT_SELECT_CLASSIC =
  "*, item:equipment_items(id, name, category, qr_code), system:equipment_systems(id, name, description, qr_code)";
const EVENT_EQUIPMENT_SELECT_V2 =
  "*, item:equipment_items(id, name, category, qr_code, gear_type_id), system:equipment_systems(id, name, description, qr_code, gear_type_id, contents_qty, status)";
const EQUIPMENT_SYSTEMS_SELECT_V2 = "id, name, qr_code, gear_type_id, contents_qty, status, is_active";
type EquipmentSystemRow = {
  id: string;
  name: string;
  qr_code?: string | null;
  gear_type_id?: string | null;
  contents_qty?: number | null;
  status?: string | null;
  is_active?: boolean;
};

const EVENT_TABS = ["client", "details", "booking", "financials", "staff", "vendors", "logistics", "photobooth", "documents", "comms", "notes"] as const;

export default async function EventDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; who?: string; what?: string; when?: string; page?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { tab } = sp;
  const activityFilter = parseActivityFilter(sp);
  const supabase = await createClient();
  // The flag decides how ?tab= resolves, so it is read before anything tab-gated.
  // Started now so it overlaps the viewer lookup below instead of adding a hop.
  type CompanyFlags = { workflows_enabled?: boolean | null; timezone?: string | null; event_page_v2?: boolean | null };
  const companySettingsPromise = (async () => {
    const full = await supabase
      .from("company_settings")
      .select("workflows_enabled, timezone, event_page_v2")
      .eq("id", true)
      .maybeSingle();
    if (isEventPageV2ColumnMissing(full.error)) {
      // Migration 00259 not applied yet: keep workflows working without the column.
      const legacy = await supabase.from("company_settings").select("workflows_enabled, timezone").eq("id", true).maybeSingle();
      return { data: legacy.data as CompanyFlags | null, error: full.error };
    }
    return { data: full.data as CompanyFlags | null, error: full.error };
  })();

  // Same cached getMe() the layout already loaded. Delete is master_admin only;
  // a failed lookup no longer falls open to master_admin. Owners with no employee
  // row still resolve as master_admin inside getMe.
  const viewer = await getMe(supabase);
  // Field staff (employee / marketing): assigned events only, money-free — a
  // separate read path over the xos_fs_* views (see fieldStaffLoader.ts).
  if (viewer?.fieldStaff) {
    return <FieldStaffEventPage supabase={supabase} me={viewer} id={id} tab={tab} />;
  }
  const tier = viewer?.role;
  const canDelete = tier === "master_admin";
  const canArchive = tier === "master_admin" || tier === "admin" || tier === "salesperson";
  // Errors (data null) until migration 00257 adds the column → workflows stay off.
  const { data: workflowSettings, error: workflowSettingsError } = await companySettingsPromise;
  const eventPageV2 = readEventPageV2Flag(workflowSettings, workflowSettingsError);
  // Classic keeps its eleven tabs (default Client). v2 resolves old ?tab= links
  // onto the new eight (default Overview); photobooth falls back once the event
  // is known to have no booth, below.
  const activeTab: string = eventPageV2
    ? resolveEventV2Tab(tab)
    : (EVENT_TABS as readonly string[]).includes(tab ?? "") ? (tab as string) : "client";
  // Which tabs need each classic tab's data. Classic: only the tab itself. v2: the
  // new tabs that render that content (details → Overview edit drawer + Planning,
  // notes → Planning, financials → Money, documents → Files, comms → Messages…).
  const V2_WANT: Record<string, readonly string[]> = {
    client: ["client", "planning"],
    details: ["overview", "planning"],
    booking: ["overview", "activity"],
    financials: ["money"],
    staff: ["crew"],
    vendors: ["crew"],
    logistics: ["crew"],
    documents: ["files"],
    comms: ["messages"],
    notes: ["planning"],
    photobooth: ["photobooth"],
  };
  const want = (t: string) => (eventPageV2 ? (V2_WANT[t] ?? []).includes(activeTab) : activeTab === t);
  // App Access sits on Client (classic) or Planning (v2).
  const wantAppAccess = eventPageV2 ? activeTab === "planning" : want("client");
  // Run-of-show readiness feeds the v2 Planning badge on every tab and the
  // run_of_show_ready workflow auto-check. Classic with workflows off skips it.
  const needsReadiness = eventPageV2 || !!workflowSettings?.workflows_enabled;
  const tabLoads = (dataset: Parameters<typeof loadsOnTab>[1]) => loadsOnTab(activeTab, dataset, { eventPageV2 });
  const skip = Promise.resolve({ data: null });

  // PERF: every query that depends only on the event id runs in ONE parallel
  // batch instead of 5 sequential groups — collapses ~30 round-trips into one
  // wall-clock wait. The few queries that need these results (comms, doc views,
  // signed file URLs, client notes) run in a single dependent batch below.
  // loadsOnTab is the tab that renders the control (see eventTabData). A few
  // catalogs are easy to attach to the neighboring tab and then render empty.
  const [
    { data: event },
    { data: schedule },
    { data: payments },
    { data: notes },
    { data: statuses },
    { data: helpers },
    { data: helperRuns },
    { data: staff },
    { data: employees },
    { data: eventClients },
    { data: inquirySources },
    { data: dateDefs },
    { data: customDates },
    { data: eventLogsBatch },
    { data: paySettings },
    { data: expSettings },
    { data: eventDocs },
    { data: docTemplates },
    { data: eventFiles },
    { data: eventAddons },
    { data: addonCatalog },
    { data: expenses },
    { data: expenseCategories },
    { data: trips },
    { data: vehicles },
    { data: eventTypes },
    { data: packagesList },
    { data: eventVendors },
    eventEquipmentRes,
    { data: equipmentItems },
    equipmentSystemsRes,
    { data: journeySettings },
    { data: emailTemplates },
  ] = await Promise.all([
    (async () => {
      const src = await resolveEventSource(supabase, false);
      return supabase
        .from(src.events)
        .select(
          "*, client:clients(*), status:event_statuses(*), venue:venues(*), package:packages(*), event_type:event_types(*), salesperson:employees(*), inquiry_source:inquiry_sources(*)"
        )
        .eq("id", id)
        .maybeSingle<XEvent & { inquiry_source: { name: string } | null }>();
    })(),
    supabase.from("scheduled_payments").select("*").eq("event_id", id).order("seq"),
    supabase.from("payments").select("*").eq("event_id", id).is("deleted_at", null).order("paid_at"),
    supabase.from("event_notes").select("*").eq("event_id", id).order("created_at", { ascending: false }),
    supabase
      .from("event_statuses")
      .select("id, name, color, text_color, is_booked_group, is_leads_group, is_lost_sale_group")
      .eq("is_active", true)
      .order("sort_order"),
    supabase.from("booking_helpers").select("*").eq("is_active", true).order("position"),
    supabase.from("booking_helper_runs").select("helper_id").eq("event_id", id),
    // Always select full staff/employee rows; gateStaffWagesForViewer strips pay
    // fields in this loader when event_page_v2 is on and the viewer is not owner/admin.
    supabase.from("event_staff").select(EVENT_STAFF_SELECT_WITH_WAGES).eq("event_id", id),
    supabase.from("employees").select("*").eq("is_active", true).order("first_name"),
    supabase
      .from("event_clients")
      .select("*, client:clients(*)")
      .eq("event_id", id)
      .order("is_primary", { ascending: false })
      .order("created_at"),
    want("booking")
      ? supabase.from("inquiry_sources").select("id, name").eq("is_active", true).order("name")
      : skip,
    supabase.from("custom_date_definitions").select("*").eq("is_active", true).order("sort_order"),
    want("booking") ? supabase.from("event_custom_dates").select("*").eq("event_id", id) : skip,
    // Overview keeps a short recent feed. Activity uses a filtered, paged query below.
    tabLoads("eventLog") && !(eventPageV2 && activeTab === "activity")
      ? supabase.from("event_logs").select("*").eq("event_id", id).order("created_at", { ascending: false }).limit(100)
      : skip,
    want("financials") ? supabase.from("payment_settings").select("*").eq("id", true).maybeSingle() : skip,
    want("financials") ? supabase.from("expense_settings").select("payees").eq("id", true).maybeSingle() : skip,
    supabase.from("documents").select("*").eq("event_id", id).order("created_at", { ascending: false }),
    want("documents")
      ? supabase.from("document_templates").select("id, name, doc_type").eq("is_active", true).order("name")
      : skip,
    want("documents") || want("notes")
      ? supabase.from("event_files").select("*").eq("event_id", id).order("created_at", { ascending: false })
      : skip,
    supabase.from("event_addons").select("*, addon:addons(*)").eq("event_id", id),
    tabLoads("addonCatalog")
      ? supabase.from("addons").select("*").eq("is_active", true).order("display_order")
      : skip,
    want("financials")
      ? supabase
          .from("expenses")
          .select("*, category:expense_categories(name)")
          .eq("event_id", id)
          .order("expense_date", { ascending: false })
      : skip,
    want("financials") ? supabase.from("expense_categories").select("*").eq("is_active", true).order("name") : skip,
    tabLoads("trips")
      ? supabase.from("event_trips").select("*, vehicle:vehicles(name)").eq("event_id", id).order("trip_date", { ascending: false })
      : skip,
    tabLoads("vehicles") ? supabase.from("vehicles").select("*").eq("is_active", true).order("name") : skip,
    want("details") ? supabase.from("event_types").select("id, name").eq("is_active", true).order("name") : skip,
    tabLoads("packages")
      ? supabase.from("packages").select("id, name, default_price").eq("is_active", true).order("display_order")
      : skip,
    supabase
      .from("event_vendors")
      .select("*, vendor:vendors(id, company_name, category, category_id)")
      .eq("event_id", id)
      .order("created_at"),
    supabase
      .from("event_equipment")
      .select(eventPageV2 ? EVENT_EQUIPMENT_SELECT_V2 : EVENT_EQUIPMENT_SELECT_CLASSIC)
      .eq("event_id", id)
      .order("created_at"),
    want("logistics")
      ? supabase.from("equipment_items").select("id, name, category").eq("is_active", true).order("name")
      : skip,
    want("logistics")
      ? supabase
          .from("equipment_systems")
          .select<string, EquipmentSystemRow>(eventPageV2 ? EQUIPMENT_SYSTEMS_SELECT_V2 : "id, name")
          .eq("is_active", true)
          .order("name")
      : skip,
    supabase.from("journey_settings").select("required_signing_fields").eq("id", true).maybeSingle(),
    supabase.from("email_templates").select("id, name").eq("is_active", true),
  ]);

  if (!event) notFound();

  // v2 switched on before 00264: fall back to the classic columns so the gear
  // list still loads, and keep the gear-by-case UI behind a setup note.
  let eventEquipment = eventEquipmentRes.data;
  let equipmentSystems = equipmentSystemsRes.data as EquipmentSystemRow[] | null;
  let gearColumnsReady = eventPageV2;
  if (eventPageV2 && ("error" in eventEquipmentRes && eventEquipmentRes.error || "error" in equipmentSystemsRes && equipmentSystemsRes.error)) {
    gearColumnsReady = false;
    const [eqRes, sysRes] = await Promise.all([
      supabase.from("event_equipment").select(EVENT_EQUIPMENT_SELECT_CLASSIC).eq("event_id", id).order("created_at"),
      want("logistics")
        ? supabase.from("equipment_systems").select<string, EquipmentSystemRow>("id, name").eq("is_active", true).order("name")
        : skip,
    ]);
    eventEquipment = eqRes.data;
    equipmentSystems = sysRes.data;
  }

  // Phase 7: strip wages in the loader when v2 is on and viewer is not owner/admin.
  const staffGated = gateStaffWagesForViewer(
    ((staff ?? []) as unknown as Array<Record<string, unknown>>),
    {
      eventPageV2,
      me: viewer
        ? {
            accountType: viewer.accountType,
            role: viewer.role,
            fieldStaff: viewer.fieldStaff,
            employeeId: viewer.employeeId,
          }
        : null,
    },
  );
  // Reuse gated rows everywhere the page previously used `staff`.
  const staffRows = staffGated as unknown as NonNullable<typeof staff>;
  const employeesForUi =
    eventPageV2 && !canViewCrewWages(viewer)
      ? ((employees ?? []) as Array<Record<string, unknown>>).map((e) => stripEmployeePay(e))
      : (employees ?? []);

  // Activity tab: server-side who/what/when filters + paging (newest first).
  type EventLogRow = { id: string; created_at: string; actor: string; action: string };
  let eventLogs = (eventLogsBatch ?? null) as EventLogRow[] | null;
  let activityTotal = (eventLogsBatch ?? []).length;
  let activityActors: string[] = [];
  let activityFilterUsed: ActivityFilter = activityFilter;
  if (eventPageV2 && activeTab === "activity") {
    const whenRange = activityWhenRange(activityFilter.when, workflowSettings?.timezone || "America/New_York");
    const filtered = (head = false) => {
      let q = supabase
        .from("event_logs")
        .select(head ? "id" : "*", { count: "exact", head })
        .eq("event_id", id);
      if (activityFilter.who) q = q.eq("actor", activityFilter.who);
      if (activityFilter.what) q = q.ilike("action", activityIlikePattern(activityFilter.what));
      if (whenRange) q = q.gte("created_at", whenRange.from).lt("created_at", whenRange.to);
      return q;
    };
    const pageQuery = (page: number) => {
      const { from, to } = activityRange(page);
      return filtered().order("created_at", { ascending: false }).range(from, to);
    };
    const [pageRes, { data: actorRows }] = await Promise.all([
      pageQuery(activityFilter.page),
      supabase.from("event_logs").select("actor").eq("event_id", id).order("created_at", { ascending: false }).limit(500),
    ]);
    let pageRows = pageRes.data as EventLogRow[] | null;
    let count = pageRes.count;
    // A ?page= past the end (stale link, or filters narrowed) errors / comes back
    // empty from PostgREST; show the real last page instead of "0 entries".
    if (activityFilter.page > 1 && (pageRes.error || !(pageRows ?? []).length)) {
      const { count: total } = await filtered(true);
      count = total ?? 0;
      const last = clampActivityPage(activityFilter.page, count);
      const retry = await pageQuery(last);
      pageRows = retry.data as EventLogRow[] | null;
      activityFilter.page = last;
    }
    eventLogs = (pageRows ?? []) as EventLogRow[];
    activityTotal = count ?? 0;
    activityActors = [
      ...new Set(
        ((actorRows ?? []) as Array<{ actor?: string | null }>)
          .map((r) => r.actor)
          .filter((a): a is string => !!a),
      ),
    ].sort((a, b) => a.localeCompare(b));
    activityFilterUsed = activityFilter;
  }

  // Crew & Gear extras (soft-fail before 00263/00264). Same-day rows only count
  // events that hold gear/crew (no status yet, or a status that counts toward
  // availability) — the rule the 00264 double-book guard uses.
  const loadCrewGear = eventPageV2 && want("logistics");
  type SameDayEvent = {
    id: string;
    name: string;
    event_date: string | null;
    status_id: string | null;
    status: { counts_availability: boolean | null } | null;
  };
  const holdsDate = (ev: SameDayEvent | null | undefined) =>
    !!ev && (!ev.status_id || !!ev.status?.counts_availability);
  const SAME_DAY_EVENT = "event:events!inner(id, name, event_date, archived_at, status_id, status:event_statuses(counts_availability))";
  const [
    gearTypesRes,
    { data: gearRequirementRows },
    { data: serviceCategoryRows },
    { data: packageItemRows },
    { data: sameDayStaffRaw },
    { data: sameDayEquipRaw },
    { data: openCheckoutRows },
    { data: dateShortageRows },
  ] = loadCrewGear
    ? await Promise.all([
        supabase.from("gear_types").select("id, name, unit, service_category_id").eq("is_active", true).order("sort_order"),
        supabase
          .from("event_gear_requirements")
          .select("id, gear_type_id, quantity, service_category_id, source, venue_provides")
          .eq("event_id", id),
        supabase
          .from("service_categories")
          .select("id, name, slug, sort_order, is_active")
          .eq("is_active", true)
          .order("sort_order"),
        event.package_id
          ? supabase
              .from("package_items")
              .select("id, name, needed_role, service_category_id")
              .eq("package_id", event.package_id)
          : Promise.resolve({ data: [] as Array<{ id: string; name: string; needed_role: string | null; service_category_id: string }> }),
        event.event_date
          ? supabase
              .from("event_staff")
              .select<string, { employee_id: string; event_id: string; declined_at: string | null; event: SameDayEvent | null }>(
                `employee_id, event_id, declined_at, ${SAME_DAY_EVENT}`,
              )
              .eq("event.event_date", event.event_date)
              .is("event.archived_at", null)
          : Promise.resolve({ data: [] as Array<{ employee_id: string; event_id: string; declined_at: string | null; event: SameDayEvent | null }> }),
        event.event_date && gearColumnsReady
          ? supabase
              .from("event_equipment")
              .select<string, { id: string; system_id: string | null; event_id: string; event: SameDayEvent | null }>(
                `id, system_id, event_id, ${SAME_DAY_EVENT}`,
              )
              .eq("event.event_date", event.event_date)
              .is("event.archived_at", null)
              .not("system_id", "is", null)
          : Promise.resolve({ data: [] as Array<{ id: string; system_id: string | null; event_id: string; event: SameDayEvent | null }> }),
        // Cases still out from any event (a case out since last weekend is not free today).
        gearColumnsReady
          ? supabase
              .from("event_equipment")
              .select<string, { system_id: string | null; event_id: string; checked_out_at: string | null; checked_in_at: string | null; event: { event_date: string | null } | null }>(
                "system_id, event_id, checked_out_at, checked_in_at, event:events(event_date)",
              )
              .not("checked_out_at", "is", null)
              .is("checked_in_at", null)
              .not("system_id", "is", null)
          : Promise.resolve({ data: [] as Array<{ system_id: string | null; event_id: string; checked_out_at: string | null; checked_in_at: string | null; event: { event_date: string | null } | null }> }),
        // Company-wide demand vs capacity for this date (same SQL as the Gear board).
        event.event_date && gearColumnsReady
          ? supabase.rpc("gear_shortages", { p_date: event.event_date })
          : Promise.resolve({ data: [] as Array<{ gear_type_id: string; gear_type_name: string; needed: number; capacity: number; short_by: number }> }),
      ])
    : [
        { data: null, error: null },
        { data: null },
        { data: null },
        { data: null },
        { data: null },
        { data: null },
        { data: null },
        { data: null },
      ];
  const gearTypesRows = gearTypesRes.data;
  const gearReady = loadCrewGear && gearColumnsReady && !gearTypesRes.error;
  const sameDayStaffRows = (sameDayStaffRaw ?? []).filter((r) => !r.declined_at && holdsDate(r.event));
  const sameDayEquipRows = (sameDayEquipRaw ?? []).filter((r) => holdsDate(r.event));

  // Time-clock punches for the Staff tab (admin timeline / map pins).
  // Soft-fail before migration 00230 is applied.
  const punchRes = await supabase
    .from("time_punches")
    .select("id, event_staff_id, punch_type, punched_at, lat, lng, accuracy_m, distance_m, location_missing, source, note, deleted_at")
    .eq("event_id", id)
    .order("punched_at");
  const punchRows = punchRes.error ? [] : punchRes.data ?? [];
  const punchesByStaff: Record<string, import("@/components/AdminPunchPanel").PunchRow[]> = {};
  for (const p of punchRows) {
    const sid = p.event_staff_id as string;
    if (!punchesByStaff[sid]) punchesByStaff[sid] = [];
    punchesByStaff[sid].push({
      id: p.id as string,
      punch_type: p.punch_type as string,
      punched_at: p.punched_at as string,
      lat: p.lat != null ? Number(p.lat) : null,
      lng: p.lng != null ? Number(p.lng) : null,
      accuracy_m: p.accuracy_m != null ? Number(p.accuracy_m) : null,
      distance_m: p.distance_m != null ? Number(p.distance_m) : null,
      location_missing: Boolean(p.location_missing),
      source: p.source as string,
      note: (p.note as string | null) ?? null,
      deleted_at: (p.deleted_at as string | null) ?? null,
    });
  }

  const docIds = (eventDocs ?? []).map((d) => d.id);
  const linkedClientIds = (eventClients ?? []).map((ec) => ec.client_id);
  const convOr: string[] = [];
  if (linkedClientIds.length) convOr.push(`client_id.in.(${linkedClientIds.join(",")})`);
  for (const ec of eventClients ?? []) {
    const c = ec.client as { cell_phone: string | null; email: string | null } | null;
    const digits = (c?.cell_phone ?? "").replace(/\D/g, "");
    if (digits.length >= 10) convOr.push(`phone.like.*${digits.slice(-10)}`);
    if (c?.email) convOr.push(`email.ilike.${c.email}`);
  }

  // Everything that used to run one-after-another (and the second batch) now
  // shares one wait. Tab-only work is skipped when that tab is closed; badge
  // data (conversations, the photo-booth row) still loads.
  const [
    { data: planningTemplates },
    { data: deletedPayments },
    spotifyConn,
    { data: plannerSections },
    { data: boothSel },
    { data: acctRows },
    { data: allConvs },
    { data: docViews },
    { data: clientNotes },
    { data: fileLabels },
    signedUrlEntries,
    sameDayByDate,
    { data: schedTemplates },
    { data: schedRuns },
    { data: schedSettings },
    { data: schedMergeTags },
    { data: schedVendorContacts },
    { data: schedPaymentAmounts },
    appInvitesResult,
    openReportsCount,
    { data: appNotifRuns },
    { data: appNotifLog },
    { data: readinessSecRows },
    { data: readinessSongRows },
    readinessPdfCount,
  ] = await Promise.all([
    tabLoads("planningTemplates")
      ? supabase.from("planning_templates").select("id, name").eq("is_library", false).order("name")
      : skip,
    want("financials")
      ? supabase
          .from("payments")
          .select("id, amount, method, reason, paid_at, deleted_at, deleted_by")
          .eq("event_id", id)
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false })
      : skip,
    tabLoads("spotify") && viewer?.userId
      ? getSpotifyConnection(viewer.userId)
      : Promise.resolve({ connected: false, canWrite: false, displayName: null as string | null }),
    tabLoads("plannerTimeline")
      ? supabase
          .from("planning_sections")
          .select("id, title, planning_songs(count)")
          .eq("event_id", id)
          .eq("section_type", "timeline")
          .order("sort_order")
      : skip,
    supabase
      .from("event_photobooth_selection")
      .select("backdrop_id, design, updated_by, updated_at")
      .eq("event_id", id)
      .maybeSingle(),
    want("client") && linkedClientIds.length
      ? supabase.from("accounts").select("client_id").eq("account_type", "client").in("client_id", linkedClientIds)
      : skip,
    convOr.length
      ? supabase.from("hl_conversations").select("*").or(convOr.join(",")).order("last_message_at", { ascending: false })
      : Promise.resolve({ data: [] as ConvRow[] }),
    want("documents") && docIds.length
      ? supabase.from("document_views").select("document_id, ip, user_agent, viewed_at").in("document_id", docIds)
      : Promise.resolve({ data: [] as { document_id: string; ip: string | null; user_agent: string | null; viewed_at: string }[] }),
    (eventPageV2 ? activeTab === "client" : want("client")) && linkedClientIds.length
      ? supabase.from("client_notes").select("*").in("client_id", linkedClientIds).order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as { id: string; client_id: string; body: string; created_at: string }[] }),
    want("documents")
      ? supabase.from("file_label_definitions").select("id, name").eq("is_active", true).order("sort_order")
      : skip,
    (want("documents") || want("notes")) && (eventFiles ?? []).length
      ? Promise.all(
          (eventFiles ?? []).map(async (f) => {
            const { data: signed } = await supabase.storage.from("event-files").createSignedUrl(f.path, 3600);
            return [f.id, signed?.signedUrl] as const;
          }),
        )
      : Promise.resolve([] as (readonly [string, string | undefined])[]),
    event.event_date
      ? loadEventsByDate(supabase, event.event_date, event.event_date)
      : Promise.resolve({} as Awaited<ReturnType<typeof loadEventsByDate>>),
    want("comms")
      ? supabase
          .from("email_templates")
          .select(SCHEDULE_TEMPLATE_COLUMNS)
          .eq("is_active", true)
          .eq("schedule_enabled", true)
          .not("schedule_days", "is", null)
      : skip,
    want("comms")
      ? supabase.from("scheduled_email_runs").select(SCHEDULE_RUN_COLUMNS).eq("event_id", id)
      : skip,
    want("comms")
      ? supabase
          .from("company_settings")
          .select("timezone, from_email, facebook_url, instagram_url, tiktok_url, youtube_url")
          .eq("id", true)
          .maybeSingle()
      : skip,
    want("comms")
      ? supabase
          .from("merge_tags")
          .select("tag_key, group_name")
          .eq("is_active", true)
          .order("group_name")
          .order("sort_order")
          .order("tag_key")
      : skip,
    want("comms") && (eventVendors ?? []).some((v) => v.vendor_id)
      ? supabase
          .from("vendor_contacts")
          .select("vendor_id, phone, email")
          .in(
            "vendor_id",
            (eventVendors ?? []).map((v) => v.vendor_id).filter((vendorId): vendorId is string => !!vendorId),
          )
      : skip,
    want("comms") ? supabase.from("payments").select("amount").eq("event_id", id) : skip,
    wantAppAccess
      ? supabase
          .from("event_app_invites")
          .select("id, email, phone, name, role, status, invited_by_name, expires_at")
          .eq("event_id", id)
          .eq("status", "pending")
          .order("invited_at", { ascending: false })
      : skip,
    supabase
      .from("event_content_reports")
      .select("id", { count: "exact", head: true })
      .eq("event_id", id)
      .eq("status", "open"),
    want("comms")
      ? supabase
          .from("app_notification_runs")
          .select("id, template_id, trigger_key, status, created_at, app_notification_templates(name)")
          .eq("event_id", id)
          .order("created_at", { ascending: false })
          .limit(40)
      : skip,
    want("comms")
      ? supabase
          .from("app_notification_log")
          .select("id, title, status, audience_role, queued_at, sent_at, template_id")
          .eq("event_id", id)
          .order("queued_at", { ascending: false })
          .limit(40)
      : skip,
    // The Planning tab loads the full planner rows itself (want("notes") below).
    needsReadiness && !want("notes")
      ? supabase
          .from("planning_sections")
          .select("id, title, section_type, time_label, time_enabled, client_notes, deleted_by_host_at, sort_order")
          .eq("event_id", id)
          .order("sort_order")
      : skip,
    needsReadiness && !want("notes")
      ? supabase.from("planning_songs").select("section_id, title, artist, do_not_play, sort_order").eq("event_id", id).order("sort_order")
      : skip,
    needsReadiness && !(want("documents") || want("notes"))
      ? supabase
          .from("event_files")
          .select("id", { count: "exact", head: true })
          .eq("event_id", id)
          .eq("source", "upload")
          .ilike("content_type", "%pdf%")
      : Promise.resolve({ count: null as number | null, error: null }),
  ]);

  const openReportCount = openReportsCount.error ? 0 : (openReportsCount.count ?? 0);
  const sameDayEvents = event.event_date ? (sameDayByDate[event.event_date] ?? []) : [];

  const spotifySections = (plannerSections ?? []).map((s) => ({
    id: s.id as string,
    title: (s.title as string) ?? "Moment",
    songCount: (s.planning_songs as { count: number }[] | null)?.[0]?.count ?? 0,
  }));

  const clientIdsWithLogin = new Set<string>();
  for (const a of acctRows ?? []) if (a.client_id) clientIdsWithLogin.add(a.client_id as string);

  // Photo Booth tab visibility uses the selection row (loaded above). The
  // backdrop image and "picked by" name are only needed on that tab.
  type BoothDesign = {
    src?: string;
    post_url?: string | null;
    layout_size?: string | null;
    no_of_images?: string | null;
    type_name?: string | null;
  };
  const boothDesign = (boothSel?.design ?? null) as BoothDesign | null;
  let boothBackdrop: { name: string; image_url: string } | null = null;
  let boothPickedBy: string | null = null;
  if (want("photobooth") && boothSel?.backdrop_id) {
    const { data: bd } = await supabase
      .from("photobooth_backdrops")
      .select("name, image_url")
      .eq("id", boothSel.backdrop_id)
      .maybeSingle();
    boothBackdrop = bd ?? null;
  }
  if (want("photobooth") && boothSel?.updated_by) {
    const names = await resolveUserNames(supabase, [boothSel.updated_by]);
    boothPickedBy = names.get(boothSel.updated_by) ?? null;
  }

  const fileLinks = new Map<string, string>();
  for (const [fid, url] of signedUrlEntries) if (url) fileLinks.set(fid, url);

  // comms_paused / demo_mode aren't on the hand-written XEvent type; the DB columns exist (select *).
  const commsPaused = (event as { comms_paused?: boolean }).comms_paused ?? false;
  const demoMode = (event as { demo_mode?: boolean }).demo_mode ?? false;

  // ---- Planning / Notes hub: planner status (XOS vs Vibo legacy) ----
  const planningSeeded = (event as { planning_seeded?: boolean }).planning_seeded ?? false;
  const cfFields = (event.custom_fields ?? {}) as Record<string, unknown>;
  const viboLink = cfFields.vibo_link as string | undefined;
  const gdriveTimeline = (cfFields.gdrive_timeline as string | undefined) ?? null;
  const storedPlanningSource = (event as { planning_source?: string | null }).planning_source ?? null;
  const resolvedSource = resolvePlanningSource({
    planning_source: storedPlanningSource,
    planning_seeded: planningSeeded,
    vibo_link: viboLink,
  });
  // Classic hub and workflow facts ignore the v2 override (planning_source) so the
  // flag-off page is unchanged; v2 renders from resolvedSource (null = unset).
  const plannerMode: "xos" | "vibo" | "none" = planningSeeded ? "xos" : viboLink ? "vibo" : "none";
  const planningSourceColumnReady = "planning_source" in event;
  let plannerSectionCount = 0;
  let plannerSongCount = 0;
  let plannerNoteSections: { id: string; title: string; notes: string | null; staffNotes: string | null }[] = [];
  type ReadinessSectionRow = {
    id: string;
    title: string;
    section_type: string | null;
    time_label: string | null;
    time_enabled: boolean | null;
    client_notes: string | null;
    deleted_by_host_at: string | null;
    sort_order: number;
  };
  type ReadinessSongRow = {
    section_id: string;
    title: string;
    artist: string | null;
    do_not_play: boolean;
    sort_order: number;
  };
  const toReadinessSection = (s: Record<string, unknown>): ReadinessSectionRow => ({
    id: s.id as string,
    title: (s.title as string) || "Moment",
    section_type: (s.section_type as string | null) ?? null,
    time_label: (s.time_label as string | null) ?? null,
    time_enabled: (s.time_enabled as boolean | null) ?? null,
    client_notes: (s.client_notes as string | null) ?? null,
    deleted_by_host_at: (s.deleted_by_host_at as string | null) ?? null,
    sort_order: (s.sort_order as number) ?? 0,
  });
  const toReadinessSong = (s: Record<string, unknown>): ReadinessSongRow => ({
    section_id: s.section_id as string,
    title: (s.title as string) || "Untitled",
    artist: (s.artist as string | null) ?? null,
    do_not_play: Boolean(s.do_not_play),
    sort_order: (s.sort_order as number) ?? 0,
  });
  let readinessSections: ReadinessSectionRow[] = ((readinessSecRows ?? []) as Record<string, unknown>[]).map(toReadinessSection);
  let readinessSongs: ReadinessSongRow[] = ((readinessSongRows ?? []) as Record<string, unknown>[]).map(toReadinessSong);
  let doNotPlayText: string | null = null;
  const doNotPlaySongs: { id: string; title: string; artist: string | null }[] = [];
  let plannerPlaylists: { id: string; title: string; songs: { id: string; title: string; artist: string | null }[] }[] = [];
  if (want("notes")) {
    const [{ data: avoid }, { data: songRows }, secRes] = await Promise.all([
      supabase.from("planning_do_not_play_notes").select("body").eq("event_id", id).maybeSingle(),
      supabase.from("planning_songs").select("id, title, artist, do_not_play, section_id, sort_order").eq("event_id", id).order("sort_order"),
      supabase
        .from("planning_sections")
        .select("id, title, section_type, time_label, time_enabled, client_notes, songs_enabled, song_limit, deleted_by_host_at, sort_order")
        .eq("event_id", id)
        .order("sort_order"),
    ]);
    let secTitles = secRes.data;
    if (secRes.error) {
      const { data: fallback } = await supabase.from("planning_sections").select("id, title, sort_order").eq("event_id", id).order("sort_order");
      secTitles = (fallback ?? []).map((s) => ({
        ...s,
        section_type: null,
        time_label: null,
        time_enabled: null,
        client_notes: null,
        songs_enabled: false,
        song_limit: null,
        deleted_by_host_at: null,
      }));
    }
    readinessSections = ((secTitles ?? []) as Record<string, unknown>[]).map(toReadinessSection);
    readinessSongs = ((songRows ?? []) as Record<string, unknown>[]).map(toReadinessSong);
    doNotPlayText = (avoid?.body as string | null) ?? null;
    const avoidSections = new Set(
      (secTitles ?? [])
        .filter((s) => isDoNotPlaySectionTitle(String(s.title ?? "")))
        .map((s) => s.id as string),
    );
    const seen = new Set<string>();
    for (const song of songRows ?? []) {
      const songId = song.id as string;
      const onList = Boolean(song.do_not_play) || avoidSections.has(song.section_id as string);
      if (!onList || seen.has(songId)) continue;
      seen.add(songId);
      doNotPlaySongs.push({
        id: songId,
        title: (song.title as string) || "Untitled",
        artist: (song.artist as string | null) ?? null,
      });
    }
    const songsBySection = new Map<string, { id: string; title: string; artist: string | null }[]>();
    for (const song of songRows ?? []) {
      if (Boolean(song.do_not_play)) continue;
      const sid = song.section_id as string;
      const list = songsBySection.get(sid) ?? [];
      list.push({
        id: song.id as string,
        title: (song.title as string) || "Untitled",
        artist: (song.artist as string | null) ?? null,
      });
      songsBySection.set(sid, list);
    }
    plannerPlaylists = (secTitles ?? [])
      .filter((s) =>
        isMusicTabPlaylistRow({
          songs_enabled: (s as { songs_enabled?: boolean | null }).songs_enabled,
          song_limit: (s as { song_limit?: number | null }).song_limit,
          deleted_by_host_at: (s as { deleted_by_host_at?: string | null }).deleted_by_host_at,
        }),
      )
      .map((s) => ({
        id: s.id as string,
        title: (s.title as string) || "Playlist",
        songs: songsBySection.get(s.id as string) ?? [],
      }));
  }
  if (want("notes") && planningSeeded) {
    const songCount = (rows: { planning_songs?: unknown }[] | null) =>
      (rows ?? []).reduce(
        (n, s) => n + (((s.planning_songs as { count: number }[] | null)?.[0]?.count) ?? 0),
        0,
      );
    const { data: secs, error: secErr } = await supabase
      .from("planning_sections")
      .select("id, title, section_type, client_notes, planning_songs(count)")
      .eq("event_id", id)
      .order("sort_order");
    if (secErr) {
      // client_notes is added in 00207. Until that migration is applied, keep the counts.
      const { data: fallback } = await supabase.from("planning_sections").select("id, section_type, planning_songs(count)").eq("event_id", id);
      plannerSectionCount = (fallback ?? []).filter((s) => s.section_type !== "headline").length;
      plannerSongCount = songCount(fallback);
    } else {
      plannerSectionCount = (secs ?? []).filter((s) => s.section_type !== "headline").length;
      plannerSongCount = songCount(secs);
      const { data: staffRows } = await supabase
        .from("planning_section_staff_notes")
        .select("section_id, body")
        .eq("event_id", id);
      const staffById = new Map(
        (staffRows ?? []).map((row) => [row.section_id as string, (row.body as string | null) ?? null]),
      );
      plannerNoteSections = (secs ?? [])
        .filter((s) => s.section_type !== "headline")
        .map((s) => ({
          id: s.id as string,
          title: (s.title as string) || "Moment",
          notes: (s.client_notes as string | null) ?? null,
          staffNotes: staffById.get(s.id as string) ?? null,
        }));
    }
  }

  // ---- Fireflies: lives inside the Notes tab; load its data only when that's open ----
  let ffMeetings: FFMeeting[] = [];
  let ffUnlinked: FFMeeting[] = [];
  let ffCanEdit = false;
  if (want("notes")) {
    ffCanEdit = (await moduleAccess("events", supabase)) === "edit";
    const empName = (e: unknown): string | null => {
      const emp = e as { first_name?: string; last_name?: string; stage_name?: string } | null;
      if (!emp) return null;
      const n = staffDisplayName(emp, "");
      return n || null;
    };
    const mapSug = (s: Record<string, unknown>): FFSuggestion => ({
      id: s.id as string,
      text: s.text as string,
      assignee_name: (s.assignee_name as string) ?? null,
      suggested_employee_name: empName(s.employee),
      timestamp_label: (s.timestamp_label as string) ?? null,
      status: s.status as FFSuggestion["status"],
    });
    const mapMeeting = (m: Record<string, unknown>, withSug: boolean): FFMeeting => ({
      id: m.id as string,
      title: (m.title as string) ?? null,
      date: (m.meeting_date as string) ?? null,
      duration_min: (m.duration_min as number) ?? null,
      summary_overview: (m.summary_overview as string) ?? null,
      keywords: (m.keywords as string[]) ?? [],
      meeting_link: (m.meeting_link as string) ?? null,
      audio_url: (m.audio_url as string) ?? null,
      transcript_text: (m.transcript_text as string) ?? null,
      matched_by: (m.matched_by as string) ?? null,
      summary_status: (m.summary_status as string) ?? null,
      suggestions: withSug ? ((m.suggestions as Record<string, unknown>[]) ?? []).map(mapSug) : [],
    });
    const [{ data: linkedM }, { data: unlinkedM }] = await Promise.all([
      supabase
        .from("fireflies_meetings")
        .select(
          "id,title,meeting_date,duration_min,summary_overview,keywords,meeting_link,audio_url,transcript_text,matched_by,summary_status, suggestions:fireflies_suggested_tasks(id,text,assignee_name,timestamp_label,status, employee:employees!fireflies_suggested_tasks_suggested_employee_id_fkey(first_name,last_name,stage_name))",
        )
        .eq("event_id", id)
        .order("meeting_date", { ascending: false }),
      linkedClientIds.length
        ? supabase
            .from("fireflies_meetings")
            .select("id,title,meeting_date,duration_min,summary_overview,keywords,meeting_link,audio_url,transcript_text,matched_by,summary_status")
            .in("client_id", linkedClientIds)
            .is("event_id", null)
            .order("meeting_date", { ascending: false })
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ]);
    ffMeetings = ((linkedM ?? []) as Record<string, unknown>[]).map((m) => mapMeeting(m, true));
    ffUnlinked = ((unlinkedM ?? []) as Record<string, unknown>[]).map((m) => mapMeeting(m, false));
  }

  // comms tab: each event client (bride, groom, planner…) gets their thread,
  // matched in JS against the single batched conversation pull above
  const commsThreads: EventThread[] = [];
  const commsStartable: StartableClient[] = [];
  {
    const convs = (allConvs ?? []) as ConvRow[];
    const seenConvs = new Set<string>();
    for (const ec of eventClients ?? []) {
      const c = ec.client as { id: string; first_name: string; last_name: string; cell_phone: string | null; email: string | null } | null;
      if (!c) continue;
      const digits = (c.cell_phone ?? "").replace(/\D/g, "").slice(-10);
      const email = (c.email ?? "").toLowerCase();
      const matches = convs.filter(
        (cv) =>
          cv.client_id === c.id ||
          (digits.length === 10 && (cv.phone ?? "").replace(/\D/g, "").endsWith(digits)) ||
          (email !== "" && (cv.email ?? "").toLowerCase() === email)
      );
      const name = `${c.first_name} ${c.last_name}`.trim();
      const label = ec.role && ec.role !== "Client" ? `${name} · ${ec.role}` : name;
      let matched = false;
      for (const conv of matches) {
        if (seenConvs.has(conv.id)) continue;
        seenConvs.add(conv.id);
        matched = true;
        commsThreads.push({ conv, label });
      }
      if (!matched && c.cell_phone) {
        commsStartable.push({ clientId: c.id, label, phone: c.cell_phone });
      }
    }
  }
  /** client id → first matched HL conversation (for Client tab Text/Email composers). */
  const convByClientId = new Map<string, string>();
  for (const t of commsThreads) {
    const cid = t.conv.client_id;
    if (cid && !convByClientId.has(cid)) convByClientId.set(cid, t.conv.id);
  }
  for (const ec of eventClients ?? []) {
    const c = ec.client as { id: string; cell_phone: string | null; email: string | null } | null;
    if (!c || convByClientId.has(c.id)) continue;
    const digits = (c.cell_phone ?? "").replace(/\D/g, "").slice(-10);
    const email = (c.email ?? "").toLowerCase();
    const hit = commsThreads.find(
      (t) =>
        (digits.length === 10 && (t.conv.phone ?? "").replace(/\D/g, "").endsWith(digits)) ||
        (email !== "" && (t.conv.email ?? "").toLowerCase() === email),
    );
    if (hit) convByClientId.set(c.id, hit.conv.id);
  }

  type EventAddonRow = {
    id: string;
    quantity: number;
    price_override: number | null;
    price_locked?: number | null;
    description_override?: string | null;
    addon: {
      id: string;
      name: string;
      default_price: number;
      description: string | null;
      category_id?: string | null;
    } | null;
  };
  const addonRows = (eventAddons ?? []) as unknown as EventAddonRow[];
  const addonLine = (ea: EventAddonRow) =>
    ea.quantity * Number(ea.price_override ?? ea.price_locked ?? ea.addon?.default_price ?? 0);
  const addonsTotal = addonRows.reduce((s, ea) => s + addonLine(ea), 0);
  // The Photo Booth tab shows when the event has a booth add-on or a saved pick.
  const hasPhotobooth =
    !!boothSel || addonRows.some((ea) => /photo[\s-]?booth/i.test(ea.addon?.name ?? ""));
  if (eventPageV2 && activeTab === "photobooth" && !hasPhotobooth) redirect(`/events/${id}`);
  const venueSetupFee = Number(
    (event.venue as unknown as { setup_fee?: number } | null)?.setup_fee ?? 0
  );

  const total = eventTotal(event) + addonsTotal + venueSetupFee;
  // only confirmed (approved) payments count toward what's been paid; pending
  // client-reported claims (e.g. Zelle) show in the log but don't reduce balance
  const approvedPayments = (payments ?? []).filter((p: Payment) => p.status !== "pending");
  const pendingPayments = (payments ?? []).filter((p: Payment) => p.status === "pending");
  const paid = approvedPayments.reduce((s: number, p: Payment) => s + Number(p.amount), 0);
  const pendingTotal = pendingPayments.reduce((s: number, p: Payment) => s + Number(p.amount), 0);
  const balance = total - paid;

  // Scheduled emails/texts for the Comms tab. Payment math matches
  // run_scheduled_emails (not the Investment figure above): package override or
  // live catalog price, addon override or catalog price, and every payment row.
  let scheduledItems: ReturnType<typeof buildScheduledComms> = [];
  let commsTagGroups: { group: string; tags: string[] }[] = [];
  let commsSocial = { facebook: "", instagram: "", tiktok: "", youtube: "" };
  let canEditComms = false;
  let canEditEvents = false;
  if (want("comms") || want("financials")) {
    const access = await moduleAccess("events", supabase);
    if (want("comms")) canEditComms = access === "edit";
    if (want("financials")) canEditEvents = access === "edit";
  }
  if (want("comms")) {
    const activeTemplates = ((schedTemplates ?? []) as TemplateRow[])
      .map(mapTemplate)
      .filter((row): row is ScheduleTemplate => row != null);
    const runs = ((schedRuns ?? []) as RunRow[]).map(mapRun);
    const known = new Set(activeTemplates.map((row) => row.id));
    const missingIds = [...new Set(runs.map((run) => run.templateId))].filter((templateId) => !known.has(templateId));
    let historyTemplates: ScheduleTemplate[] = [];
    if (missingIds.length) {
      const { data: extra } = await supabase.from("email_templates").select(SCHEDULE_TEMPLATE_COLUMNS).in("id", missingIds);
      historyTemplates = ((extra ?? []) as TemplateRow[]).map(mapTemplate).filter((row): row is ScheduleTemplate => row != null);
    }

    const named = (
      row: { first_name?: string | null; last_name?: string | null; email?: string | null; cell_phone?: string | null; phone?: string | null } | null,
      phoneKey: "cell_phone" | "phone",
    ): DirectoryPerson | null => {
      if (!row) return null;
      return {
        name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(),
        email: row.email ?? null,
        phone: row[phoneKey] ?? null,
      };
    };

    const ev = event as XEvent & {
      booked_date?: string | null;
      quote_sent_date?: string | null;
      client?: { first_name: string; last_name: string; email: string | null; cell_phone: string | null } | null;
      salesperson?: { first_name: string; last_name: string; email: string | null; phone?: string | null } | null;
      venue?: { name: string; email: string | null; phone: string | null } | null;
    };

    const additional: DirectoryPerson[] = [];
    for (const ec of eventClients ?? []) {
      if (ec.is_primary) continue;
      const contact = named(
        ec.client as { first_name?: string; last_name?: string; email?: string | null; cell_phone?: string | null } | null,
        "cell_phone",
      );
      if (contact) additional.push(contact);
    }

    const staffRows = (staff ?? []) as {
      id: string;
      role: string | null;
      employee_id: string | null;
      declined_at: string | null;
      confirmed_at: string | null;
      employee: { first_name: string; last_name: string; email: string | null; phone: string | null } | null;
    }[];
    const staffDir: DirectoryStaff[] = staffRows.map((row) => ({
      staffId: row.id,
      name: `${row.employee?.first_name ?? ""} ${row.employee?.last_name ?? ""}`.trim(),
      email: row.employee?.email ?? null,
      phone: row.employee?.phone ?? null,
      role: row.role,
      declinedAt: row.declined_at,
      confirmedAt: row.confirmed_at,
    }));

    const vendorContacts = (schedVendorContacts ?? []) as { vendor_id: string; phone: string | null; email: string | null }[];
    const vendorDir: DirectoryVendor[] = (
      (eventVendors ?? []) as { vendor_id: string; vendor: { company_name: string | null; category_id: string | null } | null }[]
    ).map((row) => {
      const mine = vendorContacts.filter((contact) => contact.vendor_id === row.vendor_id);
      return {
        name: row.vendor?.company_name || "Vendor",
        categoryId: row.vendor?.category_id ?? null,
        emails: mine.map((contact) => contact.email).filter((email): email is string => !!email),
        phones: mine.map((contact) => contact.phone).filter((phone): phone is string => !!phone),
      };
    });

    const masters = (
      (employees ?? []) as { first_name: string; last_name: string; email: string | null; phone?: string | null; permission_tier?: string }[]
    )
      .filter((emp) => emp.permission_tier === "master_admin")
      .map((emp) => ({
        name: `${emp.first_name} ${emp.last_name}`.trim(),
        email: emp.email,
        phone: emp.phone ?? null,
      }));

    const settings = schedSettings as {
      timezone?: string | null;
      from_email?: string | null;
      facebook_url?: string | null;
      instagram_url?: string | null;
      tiktok_url?: string | null;
      youtube_url?: string | null;
    } | null;

    const schedulerAddonTotal = addonRows.reduce(
      (sum, ea) => sum + Number(ea.quantity) * Number(ea.price_override ?? ea.addon?.default_price ?? 0),
      0,
    );
    const facts: ScheduleEventFacts = {
      eventDate: ev.event_date,
      bookedDate: ev.booked_date ?? null,
      initialContactDate: ev.initial_contact_date,
      contractSentDate: ev.contract_sent_date,
      contractDueDate: ev.contract_due_date,
      contractSignedDate: ev.contract_signed_date,
      quoteSentDate: ev.quote_sent_date ?? null,
      statusId: ev.status_id,
      eventTypeId: ev.event_type_id,
      packageId: ev.package_id,
      salespersonId: ev.salesperson_id,
      addonIds: addonRows.map((ea) => ea.addon?.id).filter((addonId): addonId is string => !!addonId),
      schedulerTotal:
        Number(ev.package_price_override ?? ev.package?.default_price ?? 0) +
        schedulerAddonTotal +
        Number(ev.overtime_fee) +
        Number(ev.travel_fee) -
        Number(ev.discount1_amount) -
        Number(ev.discount2_amount),
      paymentsSum: ((schedPaymentAmounts ?? []) as { amount: number | string }[]).reduce((sum, row) => sum + Number(row.amount), 0),
      djEmployeeIds: staffRows
        .filter((row) => (row.role ?? "").toLowerCase().includes("dj") && row.employee_id)
        .map((row) => row.employee_id as string),
    };

    scheduledItems = buildScheduledComms({
      templates: activeTemplates,
      historyTemplates,
      event: facts,
      runs,
      directory: {
        primary: named(ev.client ?? null, "cell_phone"),
        additional,
        venue: ev.venue ? { name: ev.venue.name, email: ev.venue.email, phone: ev.venue.phone } : null,
        vendors: vendorDir,
        salesperson: ev.salesperson
          ? {
              name: `${ev.salesperson.first_name} ${ev.salesperson.last_name}`.trim(),
              email: ev.salesperson.email,
              phone: ev.salesperson.phone ?? null,
            }
          : null,
        staff: staffDir,
        masterAdminEmail: settings?.from_email ?? null,
        masterAdmins: masters,
      },
      commsPaused,
      timeZone: settings?.timezone || "America/New_York",
    });

    const tagGroupMap = new Map<string, string[]>();
    for (const tag of (schedMergeTags ?? []) as { tag_key: string; group_name: string }[]) {
      const arr = tagGroupMap.get(tag.group_name) ?? [];
      arr.push(`<${tag.tag_key}>`);
      tagGroupMap.set(tag.group_name, arr);
    }
    commsTagGroups = [...tagGroupMap.entries()].map(([group, tags]) => ({ group, tags }));
    commsSocial = {
      facebook: settings?.facebook_url ?? "",
      instagram: settings?.instagram_url ?? "",
      tiktok: settings?.tiktok_url ?? "",
      youtube: settings?.youtube_url ?? "",
    };
  }

  // total changed after a schedule was set (add-on / price / fee edit) → prompt to
  // update the unpaid installments, unless the office chose to keep it as is
  const schedRows = (schedule ?? []) as SchedRow[];
  const scheduleSum = Math.round(schedRows.reduce((s, r) => s + Number(r.amount), 0) * 100) / 100;
  const ackTotal = (event as { schedule_ack_total?: number | null }).schedule_ack_total;
  const scheduleOff =
    schedRows.length > 0 &&
    Math.abs(total - scheduleSum) >= 0.01 &&
    !(ackTotal != null && Math.abs(Number(ackTotal) - total) < 0.01);
  const schedSplit = scheduleOff
    ? splitSchedule(
        schedRows,
        approvedPayments.map((p: Payment) => ({
          amount: Number(p.amount),
          scheduled_payment_id: (p as { scheduled_payment_id?: string | null }).scheduled_payment_id ?? null,
        })),
      )
    : null;
  const cf = (event.custom_fields ?? {}) as Record<string, string>;

  // warn-only signing-requirements checklist (Settings → Signing Requirements)
  const requiredFields = resolveRequiredFields(
    (event.event_type as { required_signing_fields?: string[] | null } | null)?.required_signing_fields,
    (journeySettings as { required_signing_fields?: string[] | null } | null)?.required_signing_fields,
    (event.event_type as { name?: string | null; proposal_layout?: string | null } | null) ?? { name: null }
  );
  // Venue-paid (Booked EV status, a Toscana package, or an explicit flag). Same
  // rule as event_financials_hidden — an explicit per-event false still shows money.
  const financialsHidden = eventFinancialsHidden({
    hide_financials: event.hide_financials,
    package: event.package,
    status: event.status,
    event_type: event.event_type,
  });
  const missingSigning = getMissingSigningFields(requiredFields, {
    event,
    venue: event.venue as { name?: string | null; address?: string | null } | null,
    eventClients: (eventClients ?? []).map((ec) => ({
      is_primary: ec.is_primary,
      is_contract_holder: (ec as { is_contract_holder?: boolean }).is_contract_holder,
      client: ec.client as { first_name?: string | null; last_name?: string | null; email?: string | null; cell_phone?: string | null } | null,
    })),
    scheduleCount: (schedule ?? []).length,
    financialsHidden,
  });

  const uploadedPdfCount =
    want("documents") || want("notes")
      ? (eventFiles ?? []).filter(
          (f) => (f.source as string) === "upload" && ((f.content_type as string) ?? "").includes("pdf"),
        ).length
      : (readinessPdfCount.count ?? 0);
  const readinessItems = needsReadiness
    ? buildReadinessChecklist({
        source: resolvedSource,
        guest_count: event.guest_count,
        vendor_count: (eventVendors ?? []).length,
        vibo_link: viboLink,
        gdrive_timeline: gdriveTimeline,
        vibo_pdf_count: uploadedPdfCount,
        planning_seeded: planningSeeded,
        demo_mode: demoMode,
        sections: readinessSections,
        songs: readinessSongs,
      })
    : [];
  const readinessOpen = readinessOpenCount(readinessItems);
  const dayOfMoments = eventPageV2 && want("notes") ? buildDayOfPreview({ sections: readinessSections, songs: readinessSongs }) : [];

  // Workflows (Phase 2): behind company_settings.workflows_enabled. With the flag
  // off (or before 00257) this makes no queries and keeps today's checklist gate.
  // Payer split loads first so money auto-checks use client vs venue balances
  // (same numbers as the Money tab), not overall balance_due alone.
  const equipmentRows = eventEquipment ?? [];
  const payerMoney = await loadEventPayerMoney(supabase, id).catch((e) => {
    console.error("payer model money split failed", e);
    return null;
  });
  const payerModelEnabled = payerMoney !== null;
  const billingPartnerForForm = payerMoney ? partnerForVenue(payerMoney.ctx.partners, event.venue_id ?? null) : null;
  const workflowBundle = await loadWorkflowBundleForEvent(supabase, {
    settings: workflowSettings ?? null,
    event: event as never,
    staff: (staff ?? []).map((s) => ({
      notified_at: (s as { notified_at?: string | null }).notified_at ?? null,
      confirmed_at: (s as { confirmed_at?: string | null }).confirmed_at ?? null,
      start_time: (s as { start_time?: string | null }).start_time ?? null,
      end_time: (s as { end_time?: string | null }).end_time ?? null,
      timesheet_status: (s as { timesheet_status?: string | null }).timesheet_status ?? null,
    })),
    paymentsApprovedTotal: paid,
    balanceDue: balance,
    payerModelOn: payerModelEnabled,
    clientBalance: payerMoney?.split.clientBalance ?? null,
    venueBalance: payerMoney?.split.venueBalance ?? null,
    venueLabel: billingPartnerForForm?.name ?? event.venue?.name ?? null,
    hasSignedDocument: (eventDocs ?? []).some((d) => !!(d as { signed_at?: string | null }).signed_at),
    equipmentCount: equipmentRows.length,
    packedEquipmentCount: equipmentRows.filter((e) => !!(e as { packed?: boolean }).packed).length,
    plannerStarted: plannerMode !== "none",
    plannerComplete: plannerMode === "xos" && (planningSeeded || (plannerSectionCount > 0 && plannerSongCount > 0)),
    runOfShowReady: readinessIsClean(readinessItems),
  });
  const workflowView = workflowBundle.view;
  const workflowToday = workflowBundle.todayYmd ?? todayYmdInTz("America/New_York");
  const payLinkClosed = eventDateIsPast(event.event_date, workflowToday);
  const primaryHelperForStage =
    workflowView?.primaryHelperId != null
      ? (helpers ?? []).find((h) => h.id === workflowView.primaryHelperId) ?? null
      : null;

  // booking-helper action summaries (shown in the confirm dialog before running)
  const emailTplMap = Object.fromEntries((emailTemplates ?? []).map((t) => [t.id, t.name]));
  const statusMap = Object.fromEntries((statuses ?? []).map((s) => [s.id, s.name]));
  const empMap = Object.fromEntries((employees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`.trim()]));
  const dateDefMap = Object.fromEntries((dateDefs ?? []).map((d) => [d.id, d.name]));
  // only the helpers set up for this event type and the viewer's role
  const helpersWithSummary = (helpers ?? []).filter((h) => helperAllowed(h, event.event_type_id, viewer?.role)).map((h) => {
    const actions = (((h as { actions?: HelperAction[] }).actions ?? []) as HelperAction[]);
    return {
      ...h,
      // any SMS action flagged "prompt to send" makes the confirm dialog load the
      // rendered text so it can be edited or skipped before the helper runs
      sms_prompt: actions.some(
        (a) => (a.type === "send_sms" || a.type === "send_sms_staff") && a.prompt === true
      ),
      has_client_sends: actions.some(
        (a) => (a.type === "send_email" || a.type === "send_sms") && a.to !== "custom"
      ),
      // Phase 3: any outbound (client, staff, app demo) opens the send-confirm dialog
      has_sends: actions.some((a) =>
        ["send_email", "send_sms", "send_email_staff", "send_sms_staff", "send_app_demo", "send_app_notification"].includes(
          a.type,
        ),
      ),
      summary: summarizeHelperActions(actions, {
        emailTemplates: emailTplMap,
        // the templates query returns email + SMS rows, so one map names both
        smsTemplates: emailTplMap,
        statuses: statusMap,
        employees: empMap,
        dateDefs: dateDefMap,
      }),
    };
  });
  const [{ data: journeyTypes }, { data: statusAppTemplates }] = eventPageV2
    ? await Promise.all([
        supabase.from("journey_types").select("id, name"),
        supabase
          .from("app_notification_templates")
          .select("name, status_ids")
          .eq("is_active", true)
          .eq("trigger_type", "status_change"),
      ])
    : [
        { data: null as { id: string; name: string }[] | null },
        { data: null as { name: string | null; status_ids: string[] | null }[] | null },
      ];
  // archived events are frozen: runAutomations skips them
  const statusAutomations = event.archived_at
    ? {}
    : statusAutomationNames(
        event.event_type_id,
        (helpers ?? []) as { title?: string; auto_status_ids?: string[]; event_type_ids?: string[] }[],
        statusAppTemplates ?? [],
      );
  const helperLookups = {
    statuses: statusMap,
    employees: empMap,
    dateDefs: dateDefMap,
    emailTemplates: emailTplMap,
    journeys: Object.fromEntries((journeyTypes ?? []).map((j) => [j.id, j.name])),
    staffNames: ((staff ?? []) as Array<{
      employee?: { first_name?: string; last_name?: string; stage_name?: string } | null;
    }>)
      .map((s) => staffDisplayName(s.employee ?? {}, ""))
      .filter(Boolean) as string[],
  };
  const statusOptions = (statuses ?? []).map((s) => ({
    id: s.id as string,
    name: s.name as string,
    color: (s as { color?: string }).color ?? "#ccc",
    text_color: (s as { text_color?: string }).text_color ?? "#000",
    is_booked_group: (s as { is_booked_group?: boolean }).is_booked_group ?? false,
    is_leads_group: (s as { is_leads_group?: boolean }).is_leads_group ?? false,
    is_lost_sale_group: (s as { is_lost_sale_group?: boolean }).is_lost_sale_group ?? false,
  }));

  // payment-settings-driven add-payment defaults (configured in Settings → Payment Settings)
  const ps = paySettings as {
    payment_methods: string[];
    expense_payment_methods: string[];
    payment_reasons: string[];
    prefill_reasons: string[];
    autofill_no_payments: string;
    autofill_after_payments: string;
  } | null;
  const payeeOptions = (expSettings as { payees?: string[] } | null)?.payees ?? [];
  const expenseMethodOptions = ps?.expense_payment_methods ?? [];
  const methodOptions =
    ps?.payment_methods?.length ? ps.payment_methods : ["Cash", "Credit Card", "Zelle", "Other"];
  const autofillMode = approvedPayments.length === 0 ? ps?.autofill_no_payments : ps?.autofill_after_payments;
  const scheduleRows = (schedule ?? []) as ScheduledPayment[];
  const paidSoFarCount = approvedPayments.length;
  let autofillAmount: number | undefined;
  if (autofillMode === "retainer_fee") {
    autofillAmount = Number(scheduleRows[0]?.amount) || undefined;
  } else if (autofillMode === "next_scheduled") {
    autofillAmount = Number(scheduleRows[paidSoFarCount]?.amount) || (balance > 0 ? balance : undefined);
  } else if (autofillMode === "balance_due") {
    autofillAmount = balance > 0 ? balance : undefined;
  }
  const prefillReason = ps?.prefill_reasons?.[Math.min(paidSoFarCount, 2)] || "";
  const reasonOptions = Array.from(
    new Set([...(prefillReason ? [prefillReason] : []), ...(ps?.payment_reasons ?? [])])
  );

  const addPaymentBound = addPayment.bind(null, id);
  const addScheduleBound = addScheduledPayments.bind(null, id);
  const addNoteBound = addEventNote.bind(null, id);

  const dt = (v: string | null | undefined) => v ?? "—";
  const fmtTime = (t: string | null) => {
    if (!t) return "—";
    const [h, m] = t.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    const hh = h % 12 === 0 ? 12 : h % 12;
    return `${hh}:${String(m).padStart(2, "0")} ${ampm}`;
  };

  /* ---------- TAB: Client ---------- */
  const canRemove = (eventClients ?? []).length > 1;
  const appInviteError = (appInvitesResult as { error?: { code?: string; message?: string } | null } | undefined)?.error ?? null;
  const appNeedsSetup = isMissingRelation(appInviteError);
  const appMembers: AppMemberCard[] = (eventClients ?? []).flatMap((ec) => {
    const c = ec.client as {
      id: string;
      first_name: string | null;
      last_name: string | null;
      email: string | null;
      cell_phone: string | null;
    } | null;
    if (!c || !clientIdsWithLogin.has(c.id)) return [];
    const protectedMember = Boolean(ec.is_primary || (ec as { is_contract_holder?: boolean }).is_contract_holder || event.client_id === c.id);
    return [{
      clientId: c.id,
      name: `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim() || "Partner",
      email: c.email,
      phone: c.cell_phone,
      role: ec.role || "Partner",
      canRemove: !protectedMember,
    }];
  });
  // v2 Planning tab only: couple last-active and the planning-call booking link
  // (POC first, else the DJ on the event). One parallel wait; classic skips both.
  const v2PlanningOpen = eventPageV2 && activeTab === "planning";
  const planningCallEmpId = v2PlanningOpen
    ? ((event as { point_of_contact_employee_id?: string | null }).point_of_contact_employee_id ??
      ((staff ?? []) as Array<{ role?: string | null; employee_id?: string }>).find((s) => /dj/i.test(s.role ?? ""))?.employee_id ??
      null)
    : null;
  const planningCallEmp = planningCallEmpId
    ? ((employees ?? []).find((e) => e.id === planningCallEmpId) as { planning_meeting_url?: string | null } | undefined)
    : undefined;
  const [joinLinkState, lastActiveByClient, planningCallEmpRow] = await Promise.all([
    wantAppAccess ? loadJoinLinks(id) : Promise.resolve({ links: [], setup: false, error: null }),
    v2PlanningOpen && clientIdsWithLogin.size > 0
      ? loadCoupleLastActive([...clientIdsWithLogin])
      : Promise.resolve({} as Record<string, string>),
    planningCallEmpId && !planningCallEmp
      ? supabase.from("employees").select("planning_meeting_url").eq("id", planningCallEmpId).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
  ]);
  const planningMeetingUrl =
    (planningCallEmp ?? (planningCallEmpRow as { planning_meeting_url?: string | null } | null))?.planning_meeting_url?.trim() || null;

  // Field staff never reach this page (FieldStaffEventPage above). ffCanEdit is
  // computed whenever the Planning tab is open, which is the only place it renders.
  const planningPerms = planningAccessFor({ fieldStaff: false, canEditEvents: ffCanEdit });
  const appInvites: AppInviteCard[] = appNeedsSetup
    ? []
    : (((appInvitesResult as { data?: { id: string; email: string | null; phone: string | null; name: string | null; role: string | null; status: string; invited_by_name: string | null; expires_at: string }[] | null }).data ?? [])
        .map((row) => {
          const status = visibleInviteStatus(row.status, Date.parse(row.expires_at), Date.now());
          if (status !== "pending" && status !== "expired") return null;
          return {
            id: row.id,
            name: row.name,
            email: row.email,
            phone: row.phone,
            role: row.role || "Partner",
            status,
            expiresAt: row.expires_at,
            invitedByName: row.invited_by_name,
          };
        })
        .filter((row): row is AppInviteCard => row != null));

  const appAccessBlock = (
    <EventAppAccess
      eventId={id}
      needsSetup={appNeedsSetup}
      loadError={!appNeedsSetup && appInviteError ? "Couldn't load app invites." : null}
      members={appMembers}
      invites={appInvites}
      links={joinLinkState.links}
      linksNeedSetup={joinLinkState.setup}
      linksError={joinLinkState.error}
      maskLinks={eventPageV2}
    />
  );
  const demoModeBlock = <EventDemoMode eventId={id} demoMode={demoMode} />;

  const clientTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      {(eventClients ?? []).map((ec) => {
          const c = ec.client as {
            id: string;
            first_name: string;
            last_name: string;
            cell_phone: string | null;
            email: string | null;
            mailing_address: string | null;
          } | null;
          if (!c) return null;
          const notesForClient = (clientNotes ?? []).filter((n) => n.client_id === c.id);
          return (
            <div key={ec.id} className={`card p-5 ${ec.is_primary ? "ring-1 ring-brand-light/40" : ""}`}>
              <div className="mb-3 flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-zinc-900 dark:text-white">
                    <Link href={`/clients/${c.id}`} className="hover:text-brand dark:text-brand-lighter hover:underline">
                      {c.first_name} {c.last_name}
                    </Link>
                  </h2>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span className="rounded bg-black/[0.07] dark:bg-white/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
                      {ec.role}
                    </span>
                    {ec.is_primary && (
                      <span className="rounded bg-gradient-to-r from-brand to-brand-light px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        Primary
                      </span>
                    )}
                    {(ec as { is_contract_holder?: boolean }).is_contract_holder && (
                      <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        Contract Holder
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2 text-xs">
                  <form action={toggleContractHolder.bind(null, id, ec.id, !(ec as { is_contract_holder?: boolean }).is_contract_holder)}>
                    <button className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline">
                      {(ec as { is_contract_holder?: boolean }).is_contract_holder ? "Unset holder" : "Mark holder"}
                    </button>
                  </form>
                  {!ec.is_primary && (
                    <form action={setPrimaryEventClient.bind(null, id, ec.id)}>
                      <button className="font-semibold text-brand dark:text-brand-lighter hover:underline">Make Primary</button>
                    </form>
                  )}
                  {c.email && (
                    <InviteToXosButton
                      eventId={id}
                      clientId={c.id}
                      hasLogin={clientIdsWithLogin.has(c.id)}
                      action={inviteEventClientToXos}
                    />
                  )}
                  {canRemove && !ec.is_primary && (
                    <form action={removeEventClient.bind(null, id, ec.id)}>
                      <button className="font-semibold text-red-600 dark:text-red-400 hover:underline">Remove</button>
                    </form>
                  )}
                </div>
              </div>
              <dl className="space-y-1.5 text-sm">
                <div className="flex justify-between"><dt className="text-zinc-500">Cell</dt><dd>{dt(displayPhone(c.cell_phone) || null)}</dd></div>
                <div className="flex justify-between"><dt className="text-zinc-500">Email</dt><dd>{dt(c.email)}</dd></div>
                <div className="flex justify-between"><dt className="text-zinc-500">Address</dt><dd>{dt(c.mailing_address)}</dd></div>
              </dl>

              <h3 className="label-xs mt-4">Client Notes</h3>
              <form action={addClientNote.bind(null, id, c.id)} className="mb-2 flex gap-2">
                <input name="body" placeholder={`Note about ${c.first_name}…`} className="input w-full py-1.5 text-xs" />
                <SaveButton className="btn-ghost px-3 py-1 text-xs" savedLabel="Added">Add</SaveButton>
              </form>
              <ul className="space-y-1.5">
                {notesForClient.map((n) => (
                  <li key={n.id} className="rounded-lg bg-black/[0.04] dark:bg-white/[0.05] p-2 text-xs">
                    <span className="text-zinc-700 dark:text-zinc-300">{n.body}</span>
                    <div className="mt-0.5 text-[10px] text-zinc-400 dark:text-zinc-600">
                      {(n as { author_name?: string | null }).author_name ?? "unknown"} ·{" "}
                      {new Date(n.created_at).toLocaleString()}
                    </div>
                  </li>
                ))}
                {notesForClient.length === 0 && (
                  <li className="text-xs text-zinc-400 dark:text-zinc-600">No notes yet — e.g. &quot;Mentioned she hates country music.&quot;</li>
                )}
              </ul>
            </div>
          );
        })}
      {(eventClients ?? []).length === 0 && (
        <div className="card p-5">
          <p className="text-sm text-zinc-500">No clients on this event yet — add one below.</p>
        </div>
      )}

      {/* Same grid track as the cards above, always in column 1, so this box
          shares both edges with a client card — including when several cards
          wrap onto extra rows, and on a single column below lg. */}
      <div className="card p-5 lg:col-start-1">
        <h2 className="card-title">Add Client To Event</h2>
        <ClientPicker
          attachExisting={addEventClient.bind(null, id)}
          createAndAttach={createClientAndAttach.bind(null, id)}
        />
        <p className="mt-3 text-xs text-zinc-500">
          The Primary client is the contract holder. There must always be at least one client on the event.
        </p>
      </div>
      {!eventPageV2 && (
        <>
          {appAccessBlock}
          <div className="lg:col-span-2">{demoModeBlock}</div>
        </>
      )}
    </div>
  );

  /* ---------- TAB: Details ---------- */
  const venue = event.venue as
    | (typeof event.venue & { setup_fee?: number; driving_notes?: string | null; notes?: string | null })
    | null;
  const plannerCard = (
      <div className="card p-5">
        <h2 className="card-title">
          XOS Planner{" "}
          <span className="ml-1 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-bold text-brand dark:text-brand-lighter">BETA</span>
          {demoMode && (
            <span className="ml-1 rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">Demo</span>
          )}
        </h2>
        <p className="mb-3 text-sm text-zinc-500 dark:text-zinc-400">
          The in-house client planning experience (music search + timeline + questions). Not yet part of the live client workflow.
          {demoMode ? " Demo Mode is on; progress and songs below are sample data." : ""}
        </p>

        <form action={setEventPlanningTemplate.bind(null, id)} className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-zinc-200 p-3 dark:border-white/10">
          <div className="flex-1 min-w-50">
            <label className="mb-1 block text-xs font-medium text-zinc-500">Planning template</label>
            <select name="planning_template_id" defaultValue={(event as { planning_template_id?: string | null }).planning_template_id ?? ""} className="input w-full">
              <option value="">Auto (by event type / default)</option>
              {(planningTemplates ?? []).map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
          <SaveButton className="btn-ghost px-4 py-2 text-xs" savedLabel="Applied">Apply &amp; re-seed</SaveButton>
          <p className="w-full text-[11px] text-zinc-400">Choosing a template rebuilds this event&apos;s planner from it (clears the current chapters and moments).</p>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <a href={`/portal/plan/${id}`} target="_blank" className="btn-primary">
            Open planner ↗
          </a>
          <a href={`/prep/${id}`} className="btn-ghost px-4 py-2 text-sm">
            Prep Mode
          </a>
          <SpotifyExport
            eventId={id}
            connected={spotifyConn.connected}
            canWrite={spotifyConn.canWrite}
            displayName={spotifyConn.displayName}
            sections={spotifySections}
          />
        </div>
      </div>
  );

  const viboFilesCard = (
      <div className="card p-5">
        <h2 className="card-title">Vibo & Files</h2>
        <InlineEditCard
          save={updateEventLinks.bind(null, id)}
          editLabel="Edit Links"
          fields={[
            { name: "vibo_link", label: "Vibo Event Link", type: "url", value: cf.vibo_link ?? "", span2: true, placeholder: "https://…" },
            { name: "gdrive_timeline", label: "Google Drive Timeline", type: "url", value: cf.gdrive_timeline ?? "", span2: true, placeholder: "https://…" },
            { name: "gdrive_folder", label: "Google Drive Folder", type: "url", value: cf.gdrive_folder ?? "", span2: true, placeholder: "https://…" },
            { name: "photobooth_gallery", label: "Photo Booth Gallery", type: "url", value: cf.photobooth_gallery ?? "", span2: true, placeholder: "https://…" },
          ]}
        >
          <ul className="space-y-2.5 text-sm">
            {(
              [
                ["Vibo Event", cf.vibo_link, "Music planning for this event"],
                ["Google Drive Timeline", cf.gdrive_timeline, "Event timeline document"],
                ["Google Drive Folder", cf.gdrive_folder, "All event files"],
                ["Photo Booth Gallery", cf.photobooth_gallery, "Client gallery"],
              ] as const
            ).map(([label, url, hint]) =>
              url ? (
                <li key={label}>
                  <a href={url} target="_blank" className="font-semibold text-brand dark:text-brand-lighter hover:underline">
                    {label} ↗
                  </a>
                  <div className="text-xs text-zinc-400 dark:text-zinc-600">{hint}</div>
                </li>
              ) : (
                <li key={label} className="text-zinc-400 dark:text-zinc-600">
                  {label} — not set
                </li>
              )
            )}
          </ul>
          <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-600">
            Coming soon: XOS will create the Drive folder and Vibo event automatically when an event books.
          </p>
        </InlineEditCard>
      </div>
  );

  const venueCard = (
      <div className="card p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="card-title mb-0">Venue</h2>
          {venue && event.venue_id && (
            <Link href={`/venues/${event.venue_id}`} className="text-xs font-semibold text-brand dark:text-brand-lighter hover:underline">
              Open Venue Page →
            </Link>
          )}
        </div>
        <EventVenueEditor action={updateEventVenue.bind(null, id)} hasVenue={!!venue}>
          {venue ? (
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-zinc-500">Venue</dt><dd className="font-semibold">{venue.name}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Address</dt><dd className="text-right">{[venue.address, venue.city, venue.state].filter(Boolean).join(", ") || "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Travel Fee</dt><dd>{money(venue.travel_fee)}</dd></div>
              {venue.setup_fee != null && venue.setup_fee > 0 && (
                <div className="flex justify-between"><dt className="text-zinc-500">Setup Fee</dt><dd>{money(venue.setup_fee)}</dd></div>
              )}
              {venue.load_in_details && (
                <div><dt className="text-zinc-500">Load-In</dt><dd className="mt-1 text-zinc-700 dark:text-zinc-300">{venue.load_in_details}</dd></div>
              )}
              {venue.driving_notes && (
                <div><dt className="text-zinc-500">Driving Notes</dt><dd className="mt-1 text-zinc-700 dark:text-zinc-300">{venue.driving_notes}</dd></div>
              )}
              {venue.notes && (
                <div><dt className="text-zinc-500">Venue Notes</dt><dd className="mt-1 text-zinc-700 dark:text-zinc-300">{venue.notes}</dd></div>
              )}
            </dl>
          ) : (
            <p className="text-sm text-zinc-500">No venue selected.</p>
          )}
        </EventVenueEditor>
      </div>
  );

  const detailsTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="card p-5">
        <h2 className="card-title">Event Details</h2>
        <InlineEditCard
          save={updateEventDetails.bind(null, id)}
          fields={[
            { name: "name", label: "Event Name", type: "text", value: event.name, span2: true },
            {
              name: "event_type_id",
              label: "Event Type",
              type: "select",
              value: event.event_type_id,
              options: (eventTypes ?? []).map((t) => ({ value: t.id, label: t.name })),
            },
            { name: "event_date", label: "Event Date", type: "date", value: event.event_date },
            { name: "setup_time", label: "Setup Time", type: "time", value: event.setup_time },
            { name: "guest_count", label: "Guest Count", type: "number", value: event.guest_count },
            { name: "start_time", label: "Start Time", type: "time", value: event.start_time },
            { name: "end_time", label: "End Time", type: "time", value: event.end_time },
          ]}
        >
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-zinc-500">Event Name</dt><dd className="font-semibold">{event.name || "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Event Type</dt><dd>{event.event_type?.name ?? "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Event Date</dt><dd className="font-semibold">{dt(event.event_date)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Setup Time</dt><dd>{fmtTime(event.setup_time)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Start Time</dt><dd>{fmtTime(event.start_time)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">End Time</dt><dd>{fmtTime(event.end_time)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Guest Count</dt><dd>{event.guest_count ?? "—"}</dd></div>
          </dl>
        </InlineEditCard>
      </div>

      {venueCard}

      {plannerCard}

      {viboFilesCard}
    </div>
  );

  /* ---------- TAB: Booking ---------- */
  const customValueByDef = new Map((customDates ?? []).map((cd) => [cd.definition_id, cd.value]));
  const contractNotes = (notes ?? []).filter((n) => n.kind === "contract");
  const internalNotes = (notes ?? []).filter((n) => n.kind !== "contract");
  const eventNumber = (event as unknown as { event_number?: number }).event_number;
  const bookedDate = (event as unknown as { booked_date?: string | null }).booked_date;

  const contractNotesCard = (
      <div className="card max-w-3xl p-5">
        <h2 className="card-title">Contract Notes</h2>
        <form action={addContractNote.bind(null, id)} className="mb-3 flex gap-2">
          <input name="body" placeholder="Add a note about the contract…" className="input w-full" />
          <SaveButton className="btn-primary px-5" savedLabel="Added">Add</SaveButton>
        </form>
        <ul className="space-y-2 text-sm">
          {contractNotes.map((n) => (
            <NoteItem
              key={n.id}
              note={n}
              updateAction={updateEventNote.bind(null, id, n.id)}
              deleteAction={deleteEventNote.bind(null, id, n.id)}
            />
          ))}
          {contractNotes.length === 0 && <li className="text-sm text-zinc-400 dark:text-zinc-600">No contract notes yet.</li>}
        </ul>
      </div>
  );

  const bookingTab = (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="card-title mb-0">Booking Status</h2>
            {eventNumber && (
              <span className="rounded-lg bg-black/[0.05] dark:bg-white/[0.06] px-2.5 py-1 text-xs font-bold text-zinc-700 dark:text-zinc-300">
                Event ID #{eventNumber}
              </span>
            )}
          </div>
          <BookingInfoEditor
            current={{
              statusId: event.status_id,
              sourceId: event.inquiry_source_id,
              sourceName: event.inquiry_source?.name ?? null,
              salespersonId: event.salesperson_id,
              salespersonName: event.salesperson
                ? `${event.salesperson.first_name} ${event.salesperson.last_name}`
                : null,
              pointOfContactId: (event as unknown as { point_of_contact_employee_id?: string | null }).point_of_contact_employee_id ?? null,
            }}
            statuses={statuses ?? []}
            sources={inquirySources ?? []}
            salespeople={(employees ?? []).map((e) => ({
              id: e.id,
              name: `${e.first_name} ${e.last_name}`.trim(),
            }))}
            pointsOfContact={(employees ?? []).map((e) => ({
              id: e.id,
              name: `${e.first_name} ${e.last_name}`.trim(),
            }))}
            save={updateBookingInfo.bind(null, id)}
          />
        </div>

        <div className="card p-5">
          <h2 className="card-title">Important Dates</h2>
          <form action={updateBookingDates.bind(null, id)} className="space-y-2.5">
            {(
              [
                ["initial_contact_date", "Initial Contact", event.initial_contact_date],
                ["contract_sent_date", "Contract Sent", event.contract_sent_date],
                ["contract_due_date", "Contract Due", event.contract_due_date],
                ["booked_date", "Date Booked", bookedDate ?? null],
              ] as const
            ).map(([name, label, value]) => (
              <div key={name} className="flex items-center justify-between gap-3">
                <label className="text-sm text-zinc-500">{label}</label>
                <input type="date" name={name} defaultValue={value ?? ""} className="input w-44 py-1.5" />
              </div>
            ))}
            {(dateDefs ?? []).map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3">
                <label className="text-sm text-zinc-500">{d.name}</label>
                <input
                  type="date"
                  name={`custom_${d.id}`}
                  defaultValue={customValueByDef.get(d.id) ?? ""}
                  className="input w-44 py-1.5"
                />
              </div>
            ))}
            <SaveButton className="btn-primary mt-1 px-5 py-2 text-xs">Save Dates</SaveButton>
          </form>
          <form action={addCustomDateField.bind(null, id)} className="mt-4 flex gap-2 border-t border-zinc-200 dark:border-white/[0.06] pt-3">
            <input name="name" placeholder="New custom date field (global)…" className="input w-full py-1.5 text-xs" />
            <SaveButton className="btn-ghost px-3 py-1 text-xs" savedLabel="Added">Add Field</SaveButton>
          </form>
        </div>
      </div>

      {contractNotesCard}

      <details className="card overflow-hidden">
        <summary className="cursor-pointer px-5 py-3.5 text-sm font-bold text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-white">
          Event Log
          <span className="ml-2 rounded-full bg-black/[0.07] dark:bg-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:text-zinc-400">
            {(eventLogs ?? []).length}
          </span>
        </summary>
        <div className="max-h-96 overflow-y-auto border-t border-zinc-200 dark:border-white/[0.06]">
          <table className="w-full text-sm">
            <tbody>
              {(eventLogs ?? []).map((l) => (
                <tr key={l.id} className="row">
                  <td className="px-5 py-2 whitespace-nowrap text-xs text-zinc-400 dark:text-zinc-600">
                    {new Date(l.created_at).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs font-semibold text-brand dark:text-brand-lighter">{l.actor}</td>
                  <td className="px-3 py-2 text-zinc-700 dark:text-zinc-300">{l.action}</td>
                </tr>
              ))}
              {(eventLogs ?? []).length === 0 && (
                <tr>
                  <td className="px-5 py-6 text-center text-sm text-zinc-400 dark:text-zinc-600">
                    No changes logged yet — the log starts recording once migration 00005 is applied.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );

  /* ---------- TAB: Financials ---------- */
  const wages = (staff ?? []).reduce((s: number, st: { flat_wage: number }) => s + Number(st.flat_wage), 0);
  const expensesTotal = (expenses ?? []).reduce((s, x) => s + Number(x.amount), 0);
  const netProfit = total - wages - expensesTotal;
  const totalMiles = (trips ?? []).reduce((s, t) => s + Number(t.miles), 0);
  const pkgPrice = event.package_price_override ?? event.package_price_locked ?? event.package?.default_price ?? 0;
  const pkgLiveOvertimeHourly = Number(event.package?.overtime_hourly ?? 0);
  const eventOvertimeHourly = (event as { overtime_hourly?: number | null }).overtime_hourly ?? null;

  // Who pays (Phase 5). Loaded above for workflow money facts; null when flag off.
  const addonPayerById = new Map((payerMoney?.addons ?? []).map((a) => [a.id, a.payer]));

  // description + overtime (+ package_items) pinned to the version the event was sold with
  let pkgDescription = (event.package as unknown as { description?: string | null } | null)?.description;
  let pkgVersionOvertimeHourly: number | null = null;
  let pinnedPackageSnapshot: unknown | null = null;
  const pinnedVersionNo = (event as { package_version_no?: number | null }).package_version_no;
  // Money tab v2 service-box data, started now so it overlaps the pinned-version read.
  const serviceBoxesPromise =
    eventPageV2 && want("financials")
      ? Promise.all([
          supabase.from("service_categories").select("id, name, slug, sort_order, is_active").eq("is_active", true).order("sort_order"),
          event.package_id
            ? supabase
                .from("package_items")
                .select("id, package_id, service_category_id, name, client_facing_text, quantity, addon_id, internal_value, needed_role, sort_order")
                .eq("package_id", event.package_id)
                .order("sort_order")
                .order("id")
            : Promise.resolve({ data: [] as PackageItemRow[], error: null }),
          supabase.from("addon_categories").select("id, service_category_id"),
        ])
      : null;
  if (event.package_id && pinnedVersionNo != null) {
    const { data: pinnedVersion } = await supabase
      .from("package_versions")
      .select("snapshot")
      .eq("package_id", event.package_id)
      .eq("version_no", pinnedVersionNo)
      .maybeSingle();
    pinnedPackageSnapshot = pinnedVersion?.snapshot ?? null;
    const snap = pinnedVersion?.snapshot as { description?: string | null; overtime_hourly?: number | string | null } | undefined;
    if (snap?.description !== undefined) pkgDescription = snap.description;
    if (snap && snap.overtime_hourly != null && snap.overtime_hourly !== "") {
      const n = Number(snap.overtime_hourly);
      if (Number.isFinite(n)) pkgVersionOvertimeHourly = n;
    }
  }

  // Money tab v2: service boxes + profit (owner/admin). Tolerate missing 00263.
  const canSeeProfit = canViewEventProfit(viewer);
  let moneyTabModel: ReturnType<typeof buildMoneyTabModel> | null = null;
  let catalogAddonsForBoxes: Array<{ id: string; name: string; default_price: number; serviceCategoryId: string | null }> = [];
  if (serviceBoxesPromise) {
    const [svcRes, liveItemsRes, addonCatRes] = await serviceBoxesPromise;
    const missingServiceBoxes =
      !!svcRes.error?.message?.includes("service_categories") ||
      !!liveItemsRes.error?.message?.includes("package_items");
    if (!missingServiceBoxes && (svcRes.data?.length ?? 0) > 0) {
      const categories = (svcRes.data ?? []) as ServiceCategory[];
      const addonCatMap = new Map(
        (addonCatRes.error ? [] : addonCatRes.data ?? []).map((c) => [
          c.id as string,
          (c as { service_category_id?: string | null }).service_category_id ?? null,
        ]),
      );
      catalogAddonsForBoxes = (addonCatalog ?? []).map((a) => ({
        id: a.id as string,
        name: a.name as string,
        default_price: Number(a.default_price) || 0,
        serviceCategoryId: a.category_id ? addonCatMap.get(a.category_id as string) ?? null : null,
      }));
      const feesPayer = payerMoney?.feesPayer ?? null;
      // splitEventMoney takes discounts off the client side.
      const discountPayer = payerMoney ? ("client" as const) : null;
      moneyTabModel = buildMoneyTabModel({
        categories,
        packageName: event.package?.name ?? null,
        packageAmount: Number(pkgPrice) || 0,
        packageSnapshot: pinnedPackageSnapshot,
        livePackageItems: (liveItemsRes.data ?? []) as PackageItemRow[],
        addons: addonRows.map((ea) => ({
          id: ea.id,
          name: ea.addon?.name ?? "Add-on",
          quantity: ea.quantity ?? 1,
          amount: addonLine(ea),
          payer: addonPayerById.get(ea.id) ?? null,
          serviceCategoryId: ea.addon?.category_id
            ? addonCatMap.get(ea.addon.category_id as string) ?? null
            : null,
        })),
        fees: [
          { key: "overtime", label: "Overtime", amount: Number(event.overtime_fee) || 0, payer: feesPayer },
          { key: "travel", label: "Travel fee", amount: Number(event.travel_fee) || 0, payer: feesPayer },
          {
            key: "setup",
            label: `Venue setup fee${event.venue?.name ? ` (${event.venue.name})` : ""}`,
            amount: venueSetupFee,
            payer: feesPayer,
          },
          {
            key: "discount1",
            label: event.discount1_label ? `Discount (${event.discount1_label})` : "Discount 1",
            amount: -(Number(event.discount1_amount) || 0),
            payer: discountPayer,
          },
          {
            key: "discount2",
            label: event.discount2_label ? `Discount (${event.discount2_label})` : "Discount 2",
            amount: -(Number(event.discount2_amount) || 0),
            payer: discountPayer,
          },
        ].filter((f) => f.amount !== 0),
        staff: ((staff ?? []) as Array<{
          id: string;
          role: string | null;
          flat_wage: number;
          confirmed_at?: string | null;
          declined_at?: string | null;
          service_category_id?: string | null;
          employee?: { first_name?: string; last_name?: string } | null;
        }>).map((st) => ({
          id: st.id,
          name: `${st.employee?.first_name ?? ""} ${st.employee?.last_name ?? ""}`.trim() || "Staff",
          role: st.role,
          status: st.declined_at ? "Declined" : st.confirmed_at ? "Confirmed" : "Pending",
          flatWage: Number(st.flat_wage) || 0,
          service_category_id: st.service_category_id ?? null,
        })),
        gear: ((equipmentRows ?? []) as Array<{
          id: string;
          quantity: number | null;
          service_category_id?: string | null;
          item?: { name?: string } | null;
          system?: { name?: string } | null;
        }>).map((eq) => ({
          id: eq.id,
          name: eq.item?.name ?? eq.system?.name ?? "Gear",
          quantity: eq.quantity ?? 1,
          service_category_id: eq.service_category_id ?? null,
        })),
        expenses: ((expenses ?? []) as Array<{ amount: number; service_category_id?: string | null }>).map((ex) => ({
          amount: Number(ex.amount) || 0,
          service_category_id: ex.service_category_id ?? null,
        })),
        guestCount: event.guest_count ?? null,
        includeProfit: canSeeProfit,
      });
    }
  }
  const pkgOvertimeHourly = catalogOvertimeHourly(pkgVersionOvertimeHourly, pkgLiveOvertimeHourly);
  const overtimeHourlyRate = effectiveOvertimeHourly(eventOvertimeHourly, pkgOvertimeHourly);
  // this event's own wording (Financials tab) wins over the catalog/snapshot
  const pkgBaseDescription = pkgDescription ?? "";
  const pkgDescOverride = (event as { package_description_override?: string | null }).package_description_override ?? null;
  if (pkgDescOverride) pkgDescription = pkgDescOverride;
  const pkgRules = event.package as unknown as {
    allowed_splits?: number[] | null;
    payment_terms?: string | null;
    payment_terms_days?: number | null;
  } | null;
  const paymentRules = {
    splits: pkgRules?.allowed_splits?.length ? pkgRules.allowed_splits : [1, 2, 3],
    terms: pkgRules?.payment_terms ?? "days_before",
    days: pkgRules?.payment_terms_days ?? 30,
  };

  const feeRow = "flex justify-between py-1.5 text-sm";

  // Inner content — v2 Money nests this inside Profit by service; classic wraps its own card.
  const expensesInner = (
        <>
          <h2 className="card-title">Event expenses</h2>
          <form action={addExpense.bind(null, id)} className="mb-4 grid grid-cols-2 gap-2">
            <input type="number" step="0.01" name="amount" placeholder="Amount" required className="input" />
            <input type="date" name="expense_date" className="input" />
            <select name="category_id" className="input">
              <option value="">Category…</option>
              {(expenseCategories ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <input name="new_category" placeholder="…or new category" className="input" />
            <input name="payee" placeholder="Payee (e.g. subcontractor)" list="payee-options" className="input" />
            <datalist id="payee-options">
              {payeeOptions.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <select name="payment_method" className="input">
              <option value="">Payment method…</option>
              {expenseMethodOptions.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input name="description" placeholder="Description" className="input col-span-2" />
            <div className="col-span-2">
              <SaveButton className="btn-primary px-5 py-2 text-xs" savedLabel="Added">Add Expense</SaveButton>
            </div>
          </form>
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06] text-sm">
            {(expenses ?? []).map((x) => (
              <li key={x.id} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-zinc-600 dark:text-zinc-400">
                  {x.expense_date} ·{" "}
                  <span className="rounded bg-black/[0.07] dark:bg-white/10 px-1.5 py-0.5 text-[10px] font-bold uppercase text-zinc-700 dark:text-zinc-300">
                    {(x.category as { name?: string } | null)?.name ?? "uncategorized"}
                  </span>{" "}
                  {x.payee && <span className="text-zinc-700 dark:text-zinc-300">{x.payee}</span>}
                  {x.description && <span className="text-zinc-500"> — {x.description}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="font-semibold text-red-700 dark:text-red-300">{money(x.amount)}</span>
                  <form action={deleteExpense.bind(null, id, x.id)}>
                    <button className="text-xs text-red-600 dark:text-red-400 hover:underline">✕</button>
                  </form>
                </span>
              </li>
            ))}
            {(expenses ?? []).length === 0 && <li className="py-2 text-zinc-400 dark:text-zinc-600">No expenses logged.</li>}
          </ul>
          {expensesTotal > 0 && (
            <div className="row mt-2 flex justify-between pt-2 text-sm">
              <span className="font-semibold text-zinc-700 dark:text-zinc-300">Total Expenses</span>
              <span className="font-bold text-red-700 dark:text-red-300">{money(expensesTotal)}</span>
            </div>
          )}
        </>
  );
  const expensesBlock = <div className="card p-5">{expensesInner}</div>;

  const tripsBlock = (
        <div className="card p-5">
          <h2 className="card-title">Trip Tracker</h2>
          <form action={addTrip.bind(null, id)} className="mb-4 grid grid-cols-2 gap-2">
            <input type="number" step="0.1" name="miles" placeholder="Miles" required className="input" />
            <input type="date" name="trip_date" className="input" />
            <input name="vehicle" placeholder="Vehicle" list="vehicle-list" className="input" />
            <datalist id="vehicle-list">
              {(vehicles ?? []).map((v) => (
                <option key={v.id} value={v.name} />
              ))}
            </datalist>
            <input name="notes" placeholder="Notes (e.g. venue walkthrough)" className="input" />
            <div className="col-span-2">
              <SaveButton className="btn-primary px-5 py-2 text-xs" savedLabel="Done">Log Trip</SaveButton>
            </div>
          </form>
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06] text-sm">
            {(trips ?? []).map((t) => (
              <li key={t.id} className="flex items-center justify-between py-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  {t.trip_date}
                  {(t.vehicle as { name?: string } | null)?.name && (
                    <span className="ml-2 rounded bg-black/[0.07] dark:bg-white/10 px-1.5 py-0.5 text-[10px] font-bold uppercase text-zinc-700 dark:text-zinc-300">
                      {(t.vehicle as { name?: string }).name}
                    </span>
                  )}
                  {t.notes && <span className="text-zinc-500"> — {t.notes}</span>}
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-semibold">{Number(t.miles).toFixed(1)} mi</span>
                  <form action={deleteTrip.bind(null, id, t.id)}>
                    <button className="text-xs text-red-600 dark:text-red-400 hover:underline">✕</button>
                  </form>
                </span>
              </li>
            ))}
            {(trips ?? []).length === 0 && <li className="py-2 text-zinc-400 dark:text-zinc-600">No trips logged.</li>}
          </ul>
          {totalMiles > 0 && (
            <div className="row mt-2 flex justify-between pt-2 text-sm">
              <span className="font-semibold text-zinc-700 dark:text-zinc-300">Total Miles</span>
              <span className="font-bold">{totalMiles.toFixed(1)} mi</span>
            </div>
          )}
        </div>
  );

  const packageDescriptionEditor = (
    <details className="mt-2">
      <summary className="cursor-pointer font-semibold text-brand hover:underline dark:text-brand-lighter">
        Edit description
      </summary>
      <form action={updateEventPackageDescription.bind(null, id, pkgBaseDescription)} className="mt-2 space-y-2">
        <textarea name="description" rows={6} defaultValue={pkgDescription ?? ""} className="input w-full text-xs" />
        <p className="text-[11px] text-zinc-400">
          Only changes this event (quote, proposal, contract). Clear it to go back to the package&apos;s standard description.
        </p>
        <SaveButton className="btn-primary px-4 py-1.5 text-xs">Save Description</SaveButton>
      </form>
    </details>
  );

  const addonEditControls = (ea: EventAddonRow) => (
    <>
      <details className="mb-2">
        <summary className="cursor-pointer font-semibold text-brand hover:underline dark:text-brand-lighter">
          Edit this add-on
        </summary>
        <form
          action={updateEventAddon.bind(null, id, ea.id, {
            price: Number(ea.price_locked ?? ea.addon?.default_price ?? 0),
            description: ea.addon?.description ?? "",
          })}
          className="mt-2 space-y-2"
        >
          <div className="flex flex-wrap gap-2">
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-zinc-500">Quantity</span>
              <input type="number" name="quantity" min={1} defaultValue={ea.quantity} className="input w-20 text-xs" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-zinc-500">Price each ($)</span>
              <input
                type="number"
                step="0.01"
                name="price"
                defaultValue={ea.price_override ?? ea.price_locked ?? ea.addon?.default_price ?? 0}
                className="input w-28 text-xs"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-zinc-500">Description for this event</span>
            <textarea
              name="description"
              rows={4}
              defaultValue={ea.description_override ?? ea.addon?.description ?? ""}
              className="input w-full text-xs"
            />
          </label>
          <p className="text-[11px] text-zinc-400">Only changes this event. Clear the description to use the add-on&apos;s standard wording.</p>
          <SaveButton className="btn-primary px-4 py-1.5 text-xs">Save Add-On</SaveButton>
        </form>
      </details>
      <form action={removeEventAddon.bind(null, id, ea.id)}>
        <button className="font-semibold text-red-600 dark:text-red-400 hover:underline">Remove Add-On</button>
      </form>
    </>
  );

  const feeEditFields: InlineField[] = [
      { name: "package_price_override", label: "Package Price Override ($)", type: "number", step: "0.01", value: event.package_price_override, placeholder: "blank = default" },
      { name: "deposit_value", label: "Deposit ($)", type: "number", step: "0.01", value: event.deposit_value },
      {
        name: "overtime_hourly",
        label: "Overtime hourly rate ($)",
        type: "number",
        step: "0.01",
        value: eventOvertimeHourly,
        placeholder: `blank = package default (${money(pkgOvertimeHourly)})`,
      },
      { name: "overtime_fee", label: "Overtime Fee ($)", type: "number", step: "0.01", value: event.overtime_fee },
      { name: "travel_fee", label: "Travel Fee ($)", type: "number", step: "0.01", value: event.travel_fee },
      { name: "discount1_amount", label: "Discount 1 ($)", type: "number", step: "0.01", value: event.discount1_amount },
      { name: "discount2_amount", label: "Discount 2 ($)", type: "number", step: "0.01", value: event.discount2_amount },
  ];

  const scheduleSection = (
    <>
      <h2 className="card-title">Payment Schedule</h2>
      <ul className="mb-3 space-y-1.5 text-sm">
        {(schedule ?? []).map((sp: ScheduledPayment) => (
          <li key={sp.id} className="flex justify-between">
            <span className="text-zinc-600 dark:text-zinc-400">#{sp.seq} {sp.label} · due {sp.due_date ?? "—"}</span>
            <span className="font-semibold">{money(sp.amount)}</span>
          </li>
        ))}
        {(schedule ?? []).length === 0 && (
          <li className="text-zinc-400 dark:text-zinc-600">
            {financialsHidden
              ? "Venue-paid event — Xpress does not collect a client payment schedule."
              : "No payment schedule yet — generate one under “Edit schedule & billing terms”."}
          </li>
        )}
      </ul>

      <details className="group rounded-lg border border-zinc-200 dark:border-white/10">
        <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 [&::-webkit-details-marker]:hidden">
          <span>Edit schedule &amp; billing terms</span>
          <span className="text-base leading-none transition-transform group-open:rotate-90">›</span>
        </summary>
        <div className="hidden space-y-5 border-t border-zinc-200 px-3 py-3 group-open:block dark:border-white/10">
      <div>
      <h3 className="label-xs">Generate Schedule</h3>
      <form action={addScheduleBound} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        <input type="hidden" name="total" value={total} />
        <input type="hidden" name="event_date" value={event.event_date ?? ""} />
        <div>
          <label className="label-xs">Deposit</label>
          <input type="number" step="0.01" name="deposit" defaultValue={event.deposit_value || event.package?.deposit_value || 0} className="input w-28" />
        </div>
        <div className="min-w-0 flex-1 sm:flex-none">
          <label className="label-xs">Plan</label>
          <select
            name="plan"
            defaultValue={
              eventWithinDays(event.event_date, 30)
                ? "full"
                : `split:${paymentRules.splits[0] ?? 1}`
            }
            className="input w-full sm:w-64"
          >
            <option value="full">Full payment due (entire investment)</option>
            {paymentRules.splits.map((n) => (
              <option key={n} value={`split:${n}`}>
                {n === 1 ? "Deposit + final payment" : `Deposit + ${n} payments`}
              </option>
            ))}
          </select>
        </div>
        <SaveButton className="btn-primary px-4 py-2 text-xs" savedLabel="Done">Generate</SaveButton>
      </form>
      {eventWithinDays(event.event_date, 30) && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          Event is within ~30 days — full payment due is usually the right choice.
        </p>
      )}
      <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-600">
        Full payment due = one scheduled payment for the whole investment (due today). Installment splits of{" "}
        {paymentRules.splits.join(" / ")} ·{" "}
        {paymentRules.terms === "net_days_after"
          ? `Net ${paymentRules.days} (due ${paymentRules.days} days after the event)`
          : `balance due ${paymentRules.days} days before the event`}
        . Package splits also gate the client&apos;s options in the booking agreement.
      </p>
      </div>

      <div>
      <h3 className="label-xs">Client Billing Terms (office-set)</h3>
      <form action={updateBillingTerms.bind(null, id)} className="flex flex-wrap items-end gap-2">
        <div>
          <label className="label-xs">Terms</label>
          <select name="billing_terms" defaultValue={(event as { billing_terms?: string | null }).billing_terms ?? ""} className="input w-44">
            <option value="">— Not set —</option>
            <option value="up_front">Charge up front</option>
            <option value="net_30">Net 30 (invoice)</option>
            <option value="installments">Installments</option>
          </select>
        </div>
        <div>
          <label className="label-xs"># Installments</label>
          <input type="number" min={1} name="billing_terms_count" defaultValue={(event as { billing_terms_count?: number }).billing_terms_count ?? 2} className="input w-24" />
        </div>
        <SaveButton className="btn-ghost px-4 py-2 text-xs" savedLabel="Saved">Save Terms</SaveButton>
      </form>
      <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-600">
        Applies only when the event type&apos;s Payment Chooser is{" "}
        <span className="font-semibold">Office sets</span>. Couples who pick their own plan ignore this.
      </p>
      </div>
        </div>
      </details>

      {(() => {
        const ap = event as {
          autopay_enabled?: boolean;
          autopay_vault_id?: string | null;
          autopay_consent_at?: string | null;
        };
        if (!ap.autopay_enabled) return null;
        const armed = !!ap.autopay_vault_id;
        return (
          <div
            className={`mt-3 rounded-lg px-3 py-2 text-xs ${
              armed
                ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300"
                : "bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
            }`}
          >
            <span className="font-semibold">Autopay {armed ? "armed ✓" : "consented"}</span>
            {ap.autopay_consent_at ? ` · ${new Date(ap.autopay_consent_at).toLocaleDateString()}` : ""}
            {armed
              ? " · a card is on file; due payments charge automatically."
              : " · charges begin once the client makes their first card payment (which saves the method)."}
          </div>
        );
      })()}
    </>
  );

  const pendingPaymentsNotice =
    pendingPayments.length > 0 && (
      <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
        ⏳ {pendingPayments.length} pending {pendingPayments.length === 1 ? "claim" : "claims"} awaiting confirmation
        ({money(pendingTotal)}). These are <strong>not</strong> counted toward the balance until you confirm them.
      </div>
    );

  const paymentEditDetails = (p: Payment) => (
    <details className="mt-1">
      <summary className="cursor-pointer text-[11px] font-semibold text-brand hover:underline dark:text-brand-lighter">
        Edit
      </summary>
      <form action={updatePayment.bind(null, p.id, id)} className="mt-2 flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="label-xs">Amount</span>
          <input
            type="number"
            step="0.01"
            name="amount"
            defaultValue={Number(p.amount).toFixed(2)}
            disabled={!!p.paypal_capture_id}
            title={p.paypal_capture_id ? "Card/PayPal amount is what was captured — can't be changed" : undefined}
            className="input w-28 text-xs disabled:opacity-60"
          />
        </label>
        <label className="block">
          <span className="label-xs">Date</span>
          <input type="date" name="paid_at" defaultValue={(p.paid_at ?? "").slice(0, 10)} className="input w-36 text-xs" />
        </label>
        <label className="block">
          <span className="label-xs">Method</span>
          <select name="method" defaultValue={p.method} className="input w-32 text-xs">
            {[...new Set([p.method, ...methodOptions])].map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label-xs">Reason</span>
          <select name="reason" defaultValue={p.reason ?? ""} className="input w-36 text-xs">
            <option value="">— Reason —</option>
            {[...new Set([...(p.reason ? [p.reason] : []), ...reasonOptions])].map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="block w-full">
          <span className="label-xs">Note</span>
          <textarea name="notes" rows={3} defaultValue={p.notes ?? ""} placeholder="e.g. check #1042, Zelle from Mom" className="input w-full text-xs" />
        </label>
        <SaveButton className="btn-primary px-3 py-1.5 text-xs">Save Payment</SaveButton>
      </form>
    </details>
  );

  const pendingPaymentActions = (p: Payment) => (
    <div className="mt-1 flex flex-col items-end gap-1.5">
      <form action={confirmPayment.bind(null, p.id, id)} className="flex items-center gap-1.5">
        <input
          name="note"
          placeholder="Zelle details / note"
          className="w-36 rounded border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 dark:border-white/10 dark:bg-white/5 dark:text-zinc-200"
        />
        <SaveButton className="btn-ghost px-2 py-1 text-[11px]" savedLabel="✓">Confirm received</SaveButton>
      </form>
      <form action={removePayment.bind(null, p.id, id)}>
        <SaveButton className="px-2 py-1 text-[11px] text-red-600 hover:underline dark:text-red-400" savedLabel="Removed">Remove</SaveButton>
      </form>
    </div>
  );

  const removedPaymentsBlock =
    (deletedPayments ?? []).length > 0 && (
      <div className="card p-5">
        <h2 className="card-title">Recently Removed Payments</h2>
        <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
          Removed payments are kept here so a mistaken deletion can be undone — they don&apos;t count toward the balance.
        </p>
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-white/10">
          {(deletedPayments ?? []).map((p) => (
            <li key={p.id as string} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="font-medium text-zinc-700 line-through dark:text-zinc-300">{money(Number(p.amount))}</div>
                <div className="truncate text-xs text-zinc-400">
                  {[p.method, p.reason].filter(Boolean).join(" · ")}
                  {p.deleted_by ? ` · removed by ${p.deleted_by}` : ""}
                  {p.deleted_at ? ` · ${new Date(p.deleted_at as string).toLocaleDateString()}` : ""}
                </div>
              </div>
              <form action={restorePayment.bind(null, p.id as string, id)}>
                <SaveButton className="btn-ghost px-2 py-1 text-[11px]" savedLabel="Restored">Restore</SaveButton>
              </form>
            </li>
          ))}
        </ul>
      </div>
    );

  const financialsTab = (
    <div className="space-y-5">
      {/* row 1: package & add-ons | fee summary */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="card-title">Package &amp; Add-Ons</h2>

          {event.package ? (
            <details className="mb-3 rounded-lg bg-black/[0.03] dark:bg-white/[0.04]">
              <summary className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-sm">
                <span className="font-semibold text-zinc-900 dark:text-white">{event.package.name}</span>
                <span className="font-semibold">{money(pkgPrice)}</span>
              </summary>
              <div className="border-t border-zinc-200 dark:border-white/[0.06] px-3 py-2.5 text-xs">
                <p className="whitespace-pre-line text-zinc-600 dark:text-zinc-400">
                  {pkgDescription || "No description on file."}
                </p>
                {pkgDescOverride && (
                  <p className="mt-1.5 text-[11px] font-semibold text-brand dark:text-brand-lighter">Custom wording for this event</p>
                )}
                {packageDescriptionEditor}
              </div>
            </details>
          ) : (
            <p className="mb-3 text-sm text-zinc-500">No package selected.</p>
          )}

          {addonRows.map((ea) => (
            <details key={ea.id} className="mb-2 rounded-lg bg-black/[0.03] dark:bg-white/[0.04]">
              <summary className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-sm">
                <span className="text-zinc-800 dark:text-zinc-200">
                  {ea.addon?.name ?? "?"}{" "}
                  <span className="text-xs text-zinc-500">
                    ({ea.quantity} @ {money(ea.price_override ?? ea.price_locked ?? ea.addon?.default_price ?? 0)})
                  </span>
                </span>
                <span className="font-semibold">{money(addonLine(ea))}</span>
              </summary>
              <div className="border-t border-zinc-200 dark:border-white/[0.06] px-3 py-2.5 text-xs">
                <p className="mb-2 whitespace-pre-line text-zinc-600 dark:text-zinc-400">
                  {ea.description_override || ea.addon?.description || "No description on file."}
                </p>
                {ea.description_override && (
                  <p className="-mt-1 mb-2 text-[11px] font-semibold text-brand dark:text-brand-lighter">Custom wording for this event</p>
                )}
                {addonEditControls(ea)}
              </div>
            </details>
          ))}

          <div className="row mt-3 flex justify-between pt-3 text-sm">
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">Package &amp; Add-Ons Sub Total</span>
            <span className="font-bold text-zinc-900 dark:text-white">{money(pkgPrice + addonsTotal)}</span>
          </div>

          <h3 className="label-xs mt-5">Add An Add-On</h3>
          <AddonPicker catalog={addonCatalog ?? []} action={addEventAddon.bind(null, id)} />

          {canEditEvents && (
            <ChangePackageDialog
              eventId={id}
              currentPackageId={event.package_id}
              packages={(packagesList ?? []).map((p) => ({
                id: p.id,
                name: p.name,
                default_price: (p as { default_price?: number }).default_price,
              }))}
            />
          )}
        </div>

        <div className="card p-5">
          <h2 className="card-title">Fee Summary Report</h2>
          <p className="mb-3 text-xs text-zinc-500">
            To switch packages (upgrades / replacements), use <span className="font-semibold text-zinc-700 dark:text-zinc-300">Change package</span> on the Package &amp; Add-Ons card. Edit Fees adjusts price override, deposit, and other fees for the current package only.
          </p>
          <InlineEditCard
            save={updateEventFinancials.bind(null, id)}
            editLabel="Edit Fees"
            fields={feeEditFields}
          >
          <div className="divide-y divide-white/[0.05]">
            {event.package && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">
                  {event.package.name}
                  {payerMoney && <PayerTag payer={payerMoney.packagePayer} />}
                </span>
                <span>{money(pkgPrice)}</span>
              </div>
            )}
            {addonRows.map((ea) => (
              <div key={ea.id} className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">
                  {ea.addon?.name} ({ea.quantity} @ {money(ea.price_override ?? ea.price_locked ?? ea.addon?.default_price ?? 0)})
                  {payerMoney && <PayerTag payer={addonPayerById.get(ea.id) ?? "client"} />}
                </span>
                <span>{money(addonLine(ea))}</span>
              </div>
            ))}
            <div className={feeRow}>
              <span className="text-zinc-600 dark:text-zinc-400">
                Overtime hourly rate
                {eventOvertimeHourly == null ? (
                  <span className="ml-1 text-[11px] text-zinc-400">(package default)</span>
                ) : (
                  <span className="ml-1 text-[11px] text-zinc-400">(event override)</span>
                )}
              </span>
              <span>{money(overtimeHourlyRate)}/hr</span>
            </div>
            {event.overtime_fee > 0 && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">Overtime</span>
                <span>{money(event.overtime_fee)}</span>
              </div>
            )}
            {event.travel_fee > 0 && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">Travel Fee</span>
                <span>{money(event.travel_fee)}</span>
              </div>
            )}
            {venueSetupFee > 0 && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">Venue Setup Fee ({event.venue?.name})</span>
                <span>{money(venueSetupFee)}</span>
              </div>
            )}
            {event.discount1_amount > 0 && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">Discount{event.discount1_label ? ` — ${event.discount1_label}` : " 1"}</span>
                <span className="text-emerald-600 dark:text-emerald-400">−{money(event.discount1_amount)}</span>
              </div>
            )}
            {event.discount2_amount > 0 && (
              <div className={feeRow}>
                <span className="text-zinc-600 dark:text-zinc-400">Discount{event.discount2_label ? ` — ${event.discount2_label}` : " 2"}</span>
                <span className="text-emerald-600 dark:text-emerald-400">−{money(event.discount2_amount)}</span>
              </div>
            )}
          </div>

          <div className="mt-2 flex justify-between rounded-lg bg-black/[0.05] dark:bg-white/[0.06] px-3 py-2.5 text-sm">
            <span className="font-bold text-zinc-900 dark:text-white">TOTAL FEE</span>
            <span className="font-black text-zinc-900 dark:text-white">{money(total)}</span>
          </div>
          <dl className="mt-2 space-y-1.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-zinc-500">Deposit</dt>
              <dd>{money(event.deposit_value || event.package?.deposit_value || 0)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500">Payments Received</dt>
              <dd className="text-emerald-600 dark:text-emerald-400">{money(paid)}</dd>
            </div>
          </dl>
          <div className="mt-2 flex justify-between rounded-lg bg-amber-400/10 px-3 py-2.5 text-sm">
            <span className="font-bold text-amber-800 dark:text-amber-200">BALANCE DUE</span>
            <span className="font-black text-amber-900 dark:text-amber-100">{money(balance)}</span>
          </div>
          {payerMoney && (
            <PayerBalanceStrip
              clientBalance={payerMoney.split.clientBalance}
              venueBalance={payerMoney.split.venueBalance}
              venueLabel={billingPartnerForForm?.name ?? "Venue"}
            />
          )}
          </InlineEditCard>
        </div>
      </div>

      {/* row 2: payments | profitability */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card p-5">
          {scheduleSection}

          <hr className="my-4 border-zinc-100 dark:border-white/10" />
          <h3 className="label-xs">Payments Received</h3>
          <form action={addPaymentBound} className="mb-3 flex flex-wrap items-end gap-2">
            <input
              type="number"
              step="0.01"
              name="amount"
              placeholder="Amount"
              required
              defaultValue={autofillAmount !== undefined ? autofillAmount.toFixed(2) : undefined}
              className="input w-28"
            />
            <select name="method" className="input w-36">
              {methodOptions.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <select name="reason" defaultValue={prefillReason} className="input w-40">
              <option value="">— Reason —</option>
              {reasonOptions.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            {payerModelEnabled && billingPartnerForForm && (
              <div>
                <label className="label-xs">Received from</label>
                <select name="payer" defaultValue="" className="input w-44">
                  <option value="">Auto (by method)</option>
                  <option value="client">Client</option>
                  <option value="venue">{billingPartnerForForm.name}</option>
                </select>
                <input type="hidden" name="billing_partner_id" value={billingPartnerForForm.id} />
              </div>
            )}
            <input type="date" name="paid_at" className="input w-40" />
            <SaveButton className="btn-ghost px-4 py-2 text-xs" savedLabel="Added">Add Payment</SaveButton>
          </form>
          {pendingPaymentsNotice}
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06] text-sm">
            {(payments ?? []).map((p: Payment) => {
              const isPending = p.status === "pending";
              const details = [
                p.reason,
                p.payer_name ? `Name: ${p.payer_name}` : null,
                p.paypal_capture_id ? `PayPal #${p.paypal_capture_id}` : null,
                p.bank_deposit_ref ? `Deposit: ${p.bank_deposit_ref}` : null,
                p.processing_fee ? `+${money(p.processing_fee)} fee` : null,
              ].filter(Boolean) as string[];
              // keep the note's own line breaks; drop the "-----" divider lines DJEP adds
              const noteText = (p.notes ?? "")
                .split(/\r?\n|\r/)
                .map((l) => l.trim())
                .filter((l) => l && !/^-{3,}$/.test(l))
                .join("\n");
              return (
                <li key={p.id} className={`py-2.5 ${isPending ? "rounded-lg bg-amber-50/60 px-2 dark:bg-amber-500/[0.06]" : ""}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-zinc-700 dark:text-zinc-200">
                          {new Date(p.paid_at).toLocaleDateString()}
                        </span>
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
                          {p.method}
                        </span>
                        {isPending ? (
                          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-900 dark:bg-amber-500/30 dark:text-amber-200">
                            Pending — confirm
                          </span>
                        ) : (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                            Received
                          </span>
                        )}
                      </div>
                      {details.length > 0 && (
                        <div className="mt-0.5 break-words text-xs text-zinc-500 dark:text-zinc-400">
                          {details.join(" · ")}
                        </div>
                      )}
                      {noteText && (
                        <div className="mt-1 whitespace-pre-line break-words rounded-md bg-black/[0.03] px-2 py-1.5 text-xs leading-relaxed text-zinc-600 dark:bg-white/[0.04] dark:text-zinc-400">
                          {noteText}
                        </div>
                      )}
                      {paymentEditDetails(p)}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`font-semibold ${isPending ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                        {money(p.amount)}
                      </div>
                      {isPending && pendingPaymentActions(p)}
                    </div>
                  </div>
                </li>
              );
            })}
            {(payments ?? []).length === 0 && <li className="py-2 text-zinc-500">No payments yet.</li>}
          </ul>
        </div>

        {removedPaymentsBlock}

        {/* When event_page_v2 is on, profit is owner/admin only (Money tab shows the richer card). Flag-off keeps today's office-wide view. */}
        {(!eventPageV2 || canSeeProfit) && (
        <div className="card p-5">
          <h2 className="card-title">Event Profitability</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-zinc-500">Total Fee</dt><dd>{money(total)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Employee Wages</dt><dd className="text-red-700 dark:text-red-300">−{money(wages)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Related Expenses</dt><dd className="text-red-700 dark:text-red-300">−{money(expensesTotal)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Tax</dt><dd>{money(0)}</dd></div>
            <div className="row flex justify-between pt-2">
              <dt className="font-bold text-zinc-900 dark:text-white">Net Profit</dt>
              <dd className={`text-lg font-black ${netProfit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>{money(netProfit)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500">Profit Ratio (Net Profit / Total Fee)</dt>
              <dd>{total > 0 ? `${((netProfit / total) * 100).toFixed(1)}%` : "—"}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500">Cost Per Guest (Total Fee / Guest Count)</dt>
              <dd>{event.guest_count ? money(total / event.guest_count) : "—"}</dd>
            </div>
            {totalMiles > 0 && (
              <div className="flex justify-between">
                <dt className="text-zinc-500">Miles Driven</dt>
                <dd>{totalMiles.toFixed(1)} mi</dd>
              </div>
            )}
          </dl>
        </div>
        )}
      </div>

      {/* row 3: expenses | trip tracker */}
      <div className="grid gap-5 lg:grid-cols-2">
        {expensesBlock}
        {tripsBlock}
      </div>
    </div>
  );

  /* ---------- TAB: Vendors ---------- */
  type EventVendorRow = {
    id: string;
    role: string;
    notes: string | null;
    vendor: { id: string; company_name: string; category: string | null } | null;
  };
  const vendorRows = (eventVendors ?? []) as unknown as EventVendorRow[];
  const linkedVendorIds = new Set(vendorRows.map((v) => v.vendor?.id));

  const vendorsTab = (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        {vendorRows.map((ev) => (
          <div key={ev.id} className="card p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-zinc-900 dark:text-white">
                  <Link href={`/vendors/${ev.vendor?.id}`} className="hover:text-brand hover:underline dark:hover:text-brand-lighter">
                    {ev.vendor?.company_name ?? "(unknown vendor)"}
                  </Link>
                </h2>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <span className="rounded bg-black/[0.07] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700 dark:bg-white/10 dark:text-zinc-300">
                    {ev.role}
                  </span>
                  {ev.vendor?.category && (
                    <span className="text-xs text-zinc-500">{ev.vendor.category}</span>
                  )}
                </div>
                {ev.notes && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">{ev.notes}</p>}
              </div>
              <div className="flex shrink-0 gap-3 text-xs">
                <Link href={`/vendors/${ev.vendor?.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                  Open →
                </Link>
                <form action={removeEventVendor.bind(null, id, ev.id)}>
                  <button className="font-semibold text-red-600 dark:text-red-400 hover:underline">Remove</button>
                </form>
              </div>
            </div>
          </div>
        ))}
        {vendorRows.length === 0 && (
          <div className="card p-5">
            <p className="text-sm text-zinc-500">No vendors on this event yet — add who you&apos;re working with below.</p>
          </div>
        )}
      </div>

      <div className="card max-w-2xl p-5">
        <h2 className="card-title">Add Vendor To Event</h2>
        <form action={addEventVendor.bind(null, id)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <label className="label-xs">Vendor</label>
            <EntityPicker
              kind="vendor"
              name="vendor_id"
              required
              excludeIds={[...linkedVendorIds].filter((v): v is string => !!v)}
            />
          </div>
          <div className="min-w-40">
            <label className="label-xs">Role On This Event</label>
            <input name="role" defaultValue="Vendor" list="vendor-roles" className="input w-full" />
            <datalist id="vendor-roles">
              {["Photographer", "Videographer", "Wedding Planner", "Florist", "Caterer", "Venue Coordinator", "Hair & Makeup", "Officiant", "Rentals"].map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </div>
          <div className="min-w-44 flex-1">
            <label className="label-xs">Notes</label>
            <input name="notes" placeholder="e.g. arrives at 2 PM" className="input w-full" />
          </div>
          <SaveButton savedLabel="Added">Add</SaveButton>
        </form>
        <p className="mt-2 text-xs text-zinc-500">
          Vendor not in the directory yet? <Link href="/vendors" className="text-brand dark:text-brand-lighter hover:underline">Add them in Vendors</Link> first.
        </p>
      </div>
    </div>
  );

  /* ---------- TAB: Logistics ---------- */
  type EquipRow = {
    id: string;
    quantity: number;
    notes: string | null;
    packed: boolean;
    checked_out_at: string | null;
    checked_in_at: string | null;
    item: { id: string; name: string; category: string | null; qr_code: string } | null;
    system: { id: string; name: string; description: string | null; qr_code: string } | null;
  };
  const equipRows = (eventEquipment ?? []) as unknown as EquipRow[];
  const packedCount = equipRows.filter((r) => r.packed).length;
  const logisticsNotes = (notes ?? []).filter((n) => n.kind === "logistics");

  const equipmentChecklistCard = (
      <div className="card p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="card-title mb-0">Equipment Checklist</h2>
          <span className="text-xs font-bold text-zinc-500">
            {packedCount}/{equipRows.length} packed
          </span>
        </div>

        <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
          {equipRows.map((r) => {
            const name = r.item?.name ?? r.system?.name ?? "?";
            const isSystem = !!r.system;
            return (
              <li key={r.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <form action={toggleEquipmentPacked.bind(null, id, r.id, !r.packed)}>
                      <button
                        title={r.packed ? "Packed — click to unpack" : "Mark as packed"}
                        className={`flex size-6 items-center justify-center rounded-md border text-xs font-black transition-colors ${
                          r.packed
                            ? "border-emerald-500 bg-emerald-500 text-white"
                            : "border-zinc-300 text-transparent hover:border-brand dark:border-white/20"
                        }`}
                      >
                        ✓
                      </button>
                    </form>
                    <div>
                      <span className={`text-sm font-semibold ${r.packed ? "text-zinc-400 line-through dark:text-zinc-600" : ""}`}>
                        {name}
                        {r.quantity > 1 && <span className="ml-1 text-xs text-zinc-500">×{r.quantity}</span>}
                      </span>
                      <span className="ml-2 rounded bg-black/[0.07] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700 dark:bg-white/10 dark:text-zinc-300">
                        {isSystem ? "System" : r.item?.category ?? "Item"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    {r.checked_out_at ? (
                      <span className="rounded bg-amber-500/15 px-2 py-1 font-semibold text-amber-700 dark:text-amber-300">
                        Out {new Date(r.checked_out_at).toLocaleDateString()}
                      </span>
                    ) : (
                      <form action={markEquipment.bind(null, id, r.id, "checked_out_at")}>
                        <button className="rounded bg-black/[0.06] px-2 py-1 font-semibold text-zinc-600 hover:bg-brand/20 dark:bg-white/[0.07] dark:text-zinc-400">
                          Check Out
                        </button>
                      </form>
                    )}
                    {r.checked_in_at ? (
                      <span className="rounded bg-emerald-500/15 px-2 py-1 font-semibold text-emerald-700 dark:text-emerald-300">
                        In {new Date(r.checked_in_at).toLocaleDateString()}
                      </span>
                    ) : (
                      <form action={markEquipment.bind(null, id, r.id, "checked_in_at")}>
                        <button className="rounded bg-black/[0.06] px-2 py-1 font-semibold text-zinc-600 hover:bg-brand/20 dark:bg-white/[0.07] dark:text-zinc-400">
                          Check In
                        </button>
                      </form>
                    )}
                    <form action={removeEventEquipment.bind(null, id, r.id)}>
                      <button className="px-1 font-semibold text-red-600 hover:underline dark:text-red-400">✕</button>
                    </form>
                  </div>
                </div>
                <form action={updateEquipmentNotes.bind(null, id, r.id)} className="mt-1.5 flex gap-2 pl-9">
                  <input
                    name="notes"
                    defaultValue={r.notes ?? ""}
                    placeholder="Equipment note — e.g. bring backup needles, left fader sticky…"
                    className="input w-full max-w-md py-1 text-xs"
                  />
                  <button className="btn-ghost px-2.5 py-0.5 text-[10px]">Save</button>
                </form>
              </li>
            );
          })}
          {equipRows.length === 0 && (
            <li className="py-4 text-sm text-zinc-500">Nothing assigned yet — build the load list below.</li>
          )}
        </ul>

        <h3 className="label-xs mt-4">Assign Equipment</h3>
        <form action={addEventEquipment.bind(null, id)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-52 flex-1">
            <select name="equipment_ref" required className="input w-full">
              <option value="">Select item or system…</option>
              {(equipmentSystems ?? []).length > 0 && (
                <optgroup label="Systems (racks & cases)">
                  {(equipmentSystems ?? []).map((s) => (
                    <option key={s.id} value={`system:${s.id}`}>📦 {s.name}</option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Items">
                {(equipmentItems ?? []).map((i) => (
                  <option key={i.id} value={`item:${i.id}`}>
                    {i.name}
                    {i.category ? ` — ${i.category}` : ""}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <input type="number" name="quantity" defaultValue={1} min={1} className="input w-16" title="Quantity" />
          <input name="notes" placeholder="Note (optional)" className="input w-48" />
          <SaveButton className="btn-primary px-4 py-2 text-xs" savedLabel="Added">Add</SaveButton>
        </form>
        <p className="mt-2 text-xs text-zinc-500">
          Manage your gear list in <Link href="/equipment" className="text-brand dark:text-brand-lighter hover:underline">Equipment</Link>.
        </p>
      </div>
  );

  const logisticsTab = (
    <div className="space-y-5">
      {equipmentChecklistCard}

      <div className="card max-w-3xl p-5">
        <h2 className="card-title">Logistics Notes</h2>
        <form action={addLogisticsNote.bind(null, id)} className="mb-3 flex gap-2">
          <input name="body" placeholder="e.g. Loading dock is on the north side, freight elevator code 4421…" className="input w-full" />
          <SaveButton className="btn-primary px-5" savedLabel="Added">Add</SaveButton>
        </form>
        <ul className="space-y-2 text-sm">
          {logisticsNotes.map((n) => (
            <li key={n.id} className="rounded-lg bg-black/[0.04] p-3 dark:bg-white/[0.05]">
              <span className="text-zinc-700 dark:text-zinc-300">{n.body}</span>
              <div className="mt-1 text-[11px] text-zinc-500">
                {n.author_name ?? "unknown"} · {new Date(n.created_at).toLocaleString()}
              </div>
            </li>
          ))}
          {logisticsNotes.length === 0 && <li className="text-sm text-zinc-500">No logistics notes yet.</li>}
        </ul>
      </div>
    </div>
  );

  /* ---------- TAB: Staff ---------- */
  const staffTab = (
    <StaffSection
      eventId={id}
      staff={(staffRows ?? []) as unknown as Parameters<typeof StaffSection>[0]["staff"]}
      employees={employeesForUi as unknown as Employee[]}
      punchesByStaff={punchesByStaff}
      canEditPunches={viewer?.can?.payroll === "edit" || viewer?.role === "master_admin" || viewer?.role === "admin"}
    />
  );

  const canSeeCrewWages = canViewCrewWages(viewer);
  const canOverrideCases = canViewEventProfit(viewer);

  const freeStaffList = (() => {
    if (!loadCrewGear || !event.event_date) return [];
    const assignedByEmployee = new Map<string, Array<{ event_id: string; event_name?: string }>>();
    for (const row of sameDayStaffRows ?? []) {
      const empId = row.employee_id as string;
      const ev = row.event as { id: string; name: string } | null;
      if (!assignedByEmployee.has(empId)) assignedByEmployee.set(empId, []);
      assignedByEmployee.get(empId)!.push({ event_id: row.event_id as string, event_name: ev?.name });
    }
    const onThis = new Set(
      ((staffRows ?? []) as Array<{ employee_id?: string | null }>).map((s) => s.employee_id).filter(Boolean) as string[],
    );
    return staffFreeOnDate({
      employees: employeesForUi as Array<{
        id: string;
        first_name: string;
        last_name: string;
        stage_name?: string | null;
        is_active?: boolean | null;
      }>,
      assignedByEmployee,
      currentEventId: id,
      onThisEvent: onThis,
    });
  })();

  const casesOnDateList = sameDayEquipRows
    .filter((r) => r.system_id && r.event_id !== id)
    .map((r) => ({
      system_id: r.system_id as string,
      event_id: r.event_id,
      event_name: r.event?.name ?? "Another event",
      event_equipment_id: r.id,
    }));

  const checkoutFlagList = (() => {
    const flags = new Map<string, { system_id: string; notCheckedIn: boolean; overdue: boolean }>();
    for (const r of openCheckoutRows ?? []) {
      const sid = r.system_id;
      if (!sid || r.event_id === id) continue;
      const overdue = isGearCaseOverdue({
        eventDate: r.event?.event_date ?? null,
        checkedOutAt: r.checked_out_at,
        checkedInAt: r.checked_in_at,
      });
      const prev = flags.get(sid);
      flags.set(sid, { system_id: sid, notCheckedIn: true, overdue: overdue || !!prev?.overdue });
    }
    return [...flags.values()];
  })();

  const eventShortages = (() => {
    if (!gearReady || !event.event_date) return [];
    const mine = new Set(
      ((gearRequirementRows ?? []) as Array<{ gear_type_id: string; venue_provides: boolean }>)
        .filter((r) => !r.venue_provides)
        .map((r) => r.gear_type_id),
    );
    return ((dateShortageRows ?? []) as Array<{ gear_type_id: string; gear_type_name: string; needed: number; capacity: number; short_by: number }>)
      .filter((r) => mine.has(r.gear_type_id))
      .map((r) => ({
        gear_type_id: r.gear_type_id,
        name: r.gear_type_name,
        needed: Number(r.needed) || 0,
        capacity: Number(r.capacity) || 0,
        short_by: Number(r.short_by) || 0,
      }));
  })();

  const overdueOnThisEvent = ((eventEquipment ?? []) as Array<{
    checked_out_at: string | null;
    checked_in_at: string | null;
    system: { name?: string } | null;
  }>)
    .filter((r) =>
      isGearCaseOverdue({
        eventDate: event.event_date,
        checkedOutAt: r.checked_out_at,
        checkedInAt: r.checked_in_at,
      }),
    )
    .map((r) => ({ name: r.system?.name ?? "Case" }));

  const crewGearTab =
    eventPageV2 && loadCrewGear ? (
      <EventCrewGearTab
        eventId={id}
        eventDate={event.event_date}
        categories={(serviceCategoryRows ?? []) as Array<{
          id: string;
          name: string;
          slug: string;
          sort_order: number;
          is_active?: boolean;
        }>}
        staff={(staffRows ?? []) as unknown as Parameters<typeof EventCrewGearTab>[0]["staff"]}
        employees={employeesForUi as unknown as Employee[]}
        freeStaff={freeStaffList}
        crewHelper={
          primaryHelperForStage &&
          isCrewSendHelper({
            actions: (primaryHelperForStage as { actions?: Parameters<typeof isCrewSendHelper>[0]["actions"] }).actions,
          })
            ? {
                id: primaryHelperForStage.id as string,
                button_text:
                  (primaryHelperForStage as { button_text?: string }).button_text ?? primaryHelperForStage.title,
                title: primaryHelperForStage.title as string,
              }
            : null
        }
        packageItems={(packageItemRows ?? []) as Array<{
          id: string;
          name: string;
          needed_role: string | null;
          service_category_id: string;
        }>}
        gearTypes={(gearTypesRows ?? []) as Array<{
          id: string;
          name: string;
          unit: string;
          service_category_id: string | null;
        }>}
        requirements={(gearRequirementRows ?? []) as Array<{
          id: string;
          gear_type_id: string;
          quantity: number;
          service_category_id: string | null;
          source: string;
          venue_provides: boolean;
        }>}
        equipment={
          (eventEquipment ?? []) as unknown as Parameters<typeof EventCrewGearTab>[0]["equipment"]
        }
        systemsForPicker={(equipmentSystems ?? []) as Parameters<typeof EventCrewGearTab>[0]["systemsForPicker"]}
        casesOnDate={casesOnDateList}
        checkoutFlags={checkoutFlagList}
        vendors={vendorRows.map((v) => ({
          id: v.id,
          role: v.role,
          notes: v.notes,
          vendor: v.vendor
            ? { id: v.vendor.id, company_name: v.vendor.company_name, category: v.vendor.category }
            : null,
        }))}
        logisticsNotes={((notes ?? []) as Array<{ id: string; body: string; created_at: string; author_name?: string | null; kind: string }>)
          .filter((n) => n.kind === "logistics")
          .map((n) => ({ id: n.id, body: n.body, created_at: n.created_at, author_name: n.author_name }))}
        venueBlock={venueCard}
        punchesByStaff={punchesByStaff}
        canEditPunches={viewer?.can?.payroll === "edit" || viewer?.role === "master_admin" || viewer?.role === "admin"}
        canViewWages={canSeeCrewWages}
        canOverrideCases={!!canOverrideCases}
        shortages={eventShortages}
        overdueOnEvent={overdueOnThisEvent}
        gearReady={gearReady}
        equipmentChecklist={equipmentChecklistCard}
      />
    ) : null;

  /* ---------- TAB: Notes ---------- */
  // ---- Planning / Notes hub data ----
  const hubStaff = ((staff ?? []) as Array<{ role?: string | null; employee?: { first_name?: string; last_name?: string; stage_name?: string } | null }>).map(
    (s) => ({
      name: staffDisplayName(s.employee ?? {}),
      employee: s.employee ?? {},
      role: s.role || "Staff",
    }),
  );
  const hubAddons = (addonRows as unknown as Array<{ addon?: { name?: string } | null; quantity?: number }>).map((a) => ({ name: a.addon?.name ?? "Add-on", qty: a.quantity ?? 1 }));
  const pkgName = (event.package as unknown as { name?: string } | null)?.name ?? null;
  const viboFiles = (eventFiles ?? []).filter((f) => (f.source as string) === "upload" && ((f.content_type as string) ?? "").includes("pdf"));
  const fileInputClass =
    "block text-xs text-zinc-500 file:mr-3 file:rounded-lg file:border-0 file:bg-gradient-to-r file:from-brand file:to-brand-light file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:brightness-110";

  const internalNotesCard = (
      <div className="card p-5">
        <h2 className="card-title">Internal Notes / Booking Comments</h2>
        <form action={addNoteBound} className="mb-4 flex gap-2">
          <input name="body" placeholder="Add a note…" className="input w-full" />
          <button className="btn-primary px-5">Add</button>
        </form>
        {event.internal_notes && (
          <p className="mb-3 rounded-lg bg-amber-400/10 p-3 text-sm text-amber-900 dark:text-amber-100">{event.internal_notes}</p>
        )}
        <ul className="space-y-2 text-sm">
          {internalNotes.map((n: { id: string; body: string; created_at: string; author_name?: string | null }) => (
            <NoteItem key={n.id} note={n} updateAction={updateEventNote.bind(null, id, n.id)} deleteAction={deleteEventNote.bind(null, id, n.id)} />
          ))}
          {internalNotes.length === 0 && !event.internal_notes && <li className="text-zinc-500">No notes yet.</li>}
        </ul>
      </div>
  );

  const notesTab = (
    <div className="max-w-3xl space-y-6">
      {want("notes") && <EventModerationPanel eventId={id} />}
      {/* Planner status */}
      <div className="card p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="card-title">Event Planner</h2>
          {plannerMode === "xos" && <span className="chip bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">XOS Planner</span>}
          {plannerMode === "vibo" && <span className="chip bg-sky-500/15 text-sky-700 dark:text-sky-300">Vibo (Legacy)</span>}
          {plannerMode === "none" && <span className="chip bg-zinc-500/15 text-zinc-600 dark:text-zinc-300">Not started</span>}
          {demoMode && <span className="chip bg-amber-500/20 text-amber-800 dark:text-amber-200">Demo Mode</span>}
        </div>
        {plannerMode === "xos" && (
          <>
            <p className="mt-1 text-sm text-zinc-500">
              {plannerSectionCount} moment{plannerSectionCount === 1 ? "" : "s"} · {plannerSongCount} song{plannerSongCount === 1 ? "" : "s"} in the in-house planner.
              {demoMode ? " (sample data, not real client prep)" : ""}
            </p>
            <EventSectionNotes eventId={id} sections={plannerNoteSections} canEdit={ffCanEdit} />
          </>
        )}
        {plannerMode === "vibo" && (
          <div className="mt-2 space-y-3">
            <p className="text-sm text-zinc-500">
              This couple is still on Vibo (legacy).{" "}
              {viboLink && (
                <a href={viboLink} target="_blank" rel="noreferrer" className="text-brand hover:underline">Open Vibo →</a>
              )}
            </p>
            <form action={uploadEventFileForm.bind(null, id)} className="flex flex-wrap items-center gap-2">
              <input type="file" name="file" accept="application/pdf" required className={fileInputClass} />
              <button className="btn-ghost px-3 py-1.5 text-xs">Upload Vibo export (PDF)</button>
            </form>
            {viboFiles.length > 0 && (
              <ul className="space-y-1 text-xs">
                {viboFiles.map((f) => (
                  <li key={f.id as string}>
                    {fileLinks.get(f.id as string) ? (
                      <a href={fileLinks.get(f.id as string)} target="_blank" rel="noreferrer" className="text-brand hover:underline">📄 {f.name as string}</a>
                    ) : (
                      <span>📄 {f.name as string}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {plannerMode === "none" && (
          <div className="mt-2 space-y-2">
            <p className="text-sm text-zinc-500">No planner yet. The in-house planner seeds when the couple starts onboarding — or upload a Vibo/timeline PDF to work from.</p>
            <form action={uploadEventFileForm.bind(null, id)} className="flex flex-wrap items-center gap-2">
              <input type="file" name="file" accept="application/pdf" required className={fileInputClass} />
              <button className="btn-ghost px-3 py-1.5 text-xs">Upload a timeline PDF</button>
            </form>
          </div>
        )}
      </div>

      {plannerMode === "xos" && plannerPlaylists.length > 0 && (
        <EventPlaylistsPanel playlists={plannerPlaylists} />
      )}

      {(plannerMode === "xos" || doNotPlaySongs.length > 0 || doNotPlayText) && (
        <DoNotPlayPanel eventId={id} text={doNotPlayText} songs={doNotPlaySongs} canEdit={ffCanEdit} />
      )}

      {/* On-site snapshot */}
      <div className="card p-5">
        <h2 className="card-title">On-Site Snapshot</h2>
        <div className="mt-1 grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <div className="label-xs">Staff working</div>
            {hubStaff.length ? (
              <ul className="space-y-0.5">
                {hubStaff.map((s, i) => (
                  <li key={i}>{s.name} <span className="text-zinc-400">· {s.role}</span></li>
                ))}
              </ul>
            ) : (
              <p className="text-zinc-500">None assigned yet</p>
            )}
          </div>
          <div>
            <div className="label-xs">Package &amp; Add-ons</div>
            <p>{pkgName ?? "No package"}</p>
            {hubAddons.length > 0 && (
              <ul className="mt-1 text-zinc-500">
                {hubAddons.map((a, i) => (
                  <li key={i}>+ {a.name}{a.qty > 1 ? ` ×${a.qty}` : ""}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {!eventPageV2 && internalNotesCard}

      {/* Fireflies calls */}
      <div>
        <h2 className="card-title mb-2">Fireflies Calls</h2>
        <EventFireflies eventId={id} meetings={ffMeetings} unlinked={ffUnlinked} canEdit={ffCanEdit} configured={firefliesConfigured()} />
      </div>
    </div>
  );

  /* ---------- TAB: Documents ---------- */
  type DocView = { document_id: string; ip: string | null; user_agent: string | null; viewed_at: string };
  const viewsByDoc = new Map<string, DocView[]>();
  ((docViews ?? []) as DocView[]).forEach((v) => {
    if (!viewsByDoc.has(v.document_id)) viewsByDoc.set(v.document_id, []);
    viewsByDoc.get(v.document_id)!.push(v);
  });

  const DOC_STATUS_STYLES: Record<string, string> = {
    draft: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300",
    final: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    sent: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    signed: "bg-emerald-600 text-white",
    void: "bg-red-500/15 text-red-700 dark:text-red-300",
  };

  const documentsTab = (
    <div className="space-y-6">
      {/* ---------- send proposal link ---------- */}
      <div className="card max-w-2xl p-5">
        <h2 className="card-title">Send Proposal Link</h2>
        <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
          A short link to this event&apos;s proposal (review &amp; sign) page — copy it to text or email the client.
        </p>
        <CopyProposalLink eventId={id} />
      </div>

      {/* ---------- generator ---------- */}
      <div className="card max-w-2xl p-5">
        <h2 className="card-title">Generate Document</h2>
        <form action={generateDocument} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="event_id" value={id} />
          <div className="min-w-56 flex-1">
            <label className="label-xs">Template</label>
            <select name="template_id" required className="input w-full">
              <option value="">Select…</option>
              {(docTemplates ?? []).map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({t.doc_type})</option>
              ))}
            </select>
          </div>
          <SaveButton className="btn-primary px-5 py-2 text-xs" savedLabel="Done">Generate</SaveButton>
        </form>
        <p className="mt-2 text-xs text-zinc-500">
          Merge tags fill from this event; the fee table uses the pinned package version. Templates are managed in{" "}
          <Link href="/documents" className="font-semibold text-brand underline dark:text-brand-lighter">Documents</Link>.
        </p>
      </div>

      {/* ---------- saved documents ---------- */}
      <div>
        <h2 className="card-title">Saved Documents</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(eventDocs ?? []).map((d) => (
            <div key={d.id} className="card p-4">
              <div className="mb-1 flex items-start justify-between gap-2">
                <Link href={`/documents/${d.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                  {d.title}
                </Link>
                <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${DOC_STATUS_STYLES[d.status] ?? DOC_STATUS_STYLES.draft}`}>
                  {d.status}
                </span>
              </div>
              <div className="text-xs text-zinc-500">
                Created {new Date(d.created_at).toLocaleDateString()}
              </div>
              {d.signed_at && (
                <div className="mt-2 inline-block rounded bg-zinc-900 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white dark:bg-white dark:text-zinc-900">
                  E-Signed on {new Date(d.signed_at).toLocaleDateString()}
                  {d.signer_name ? ` · ${d.signer_name}` : ""}
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <Link href={`/documents/${d.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">View</Link>
                <a href={`/doc/${d.id}`} target="_blank" className="font-semibold text-brand hover:underline dark:text-brand-lighter">Print / PDF</a>
                <form action={setDocumentVisibility.bind(null, d.id, id, !d.visible_to_client)} className="ml-auto">
                  <button
                    className={`rounded-md border px-2.5 py-1 font-semibold ${
                      d.visible_to_client
                        ? "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300"
                        : "border-zinc-300 text-zinc-500 dark:border-white/10"
                    }`}
                    title="Controls whether the client can see this document on their link/portal"
                  >
                    {d.visible_to_client ? "Visible To Client" : "Hidden From Client"}
                  </button>
                </form>
              </div>
            </div>
          ))}
          {(eventDocs ?? []).length === 0 && (
            <p className="card px-4 py-8 text-center text-sm text-zinc-500 md:col-span-2 xl:col-span-3">
              No documents generated for this event yet.
            </p>
          )}
        </div>
      </div>

      {/* ---------- files ---------- */}
      <EventFilesSection
        eventId={id}
        labels={(fileLabels ?? []) as { id: string; name: string }[]}
        files={(eventFiles ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          created_at: f.created_at,
          size_bytes: f.size_bytes,
          source: f.source,
          label_id: f.label_id ?? null,
          url: fileLinks.get(f.id),
        }))}
      />

      {/* ---------- e-signature link tracking ---------- */}
      {(eventDocs ?? []).length > 0 && (
        <div>
          <h2 className="card-title">E-Signature Link Tracking</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {(eventDocs ?? []).map((d) => {
              const views = viewsByDoc.get(d.id) ?? [];
              const signedAt = d.signed_at ? new Date(d.signed_at).getTime() : null;
              const viewsBefore = signedAt
                ? views.filter((v) => new Date(v.viewed_at).getTime() <= signedAt).length
                : views.length;
              const uniqueIps = new Set(views.map((v) => v.ip).filter(Boolean)).size;
              const uniqueAgents = new Set(views.map((v) => v.user_agent).filter(Boolean)).size;
              const lastVisit = views.length
                ? new Date(Math.max(...views.map((v) => new Date(v.viewed_at).getTime())))
                : null;
              const rows: [string, string][] = [
                ["E-Signature ID", String(d.access_token).replace(/-/g, "").slice(0, 22)],
                ["Page Views Before Signature", String(viewsBefore)],
                ["Total Page Views", String(views.length)],
                ["Unique IP Addresses", String(uniqueIps)],
                ["Unique Browser Agent Strings", String(uniqueAgents)],
                ["Last Visited Date", lastVisit ? lastVisit.toLocaleString() : "—"],
              ];
              return (
                <div key={d.id} className="card p-4">
                  <div className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">{d.title}</div>
                  <dl className="space-y-1 text-sm">
                    {rows.map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-4">
                        <dt className="text-zinc-500">{k}</dt>
                        <dd className="font-medium text-zinc-700 dark:text-zinc-300">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-[11px] text-zinc-400">
                    Views log automatically once the client signing link goes live (phase 2).
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  /* ---------- header helpers ---------- */
  // parse date parts from the string to avoid timezone shifts
  const dateParts = event.event_date ? event.event_date.split("-").map(Number) : null;
  const dateObj = dateParts ? new Date(dateParts[0], dateParts[1] - 1, dateParts[2]) : null;
  const primaryClient =
    (eventClients ?? []).find((ec) => ec.is_primary)?.client ?? event.client ?? null;
  const primaryClientName = primaryClient
    ? `${(primaryClient as { first_name: string }).first_name} ${(primaryClient as { last_name: string }).last_name}`
    : null;
  const primaryOrg = (primaryClient as { organization?: string | null } | null)?.organization ?? null;

  /* ---------- TAB: Photo Booth ---------- */
  const photoboothTab = (
    <div className="space-y-5">
      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="card-title mb-0">Photo Booth Selection</h2>
          <a href={`/portal/plan/${id}`} target="_blank" className="text-xs font-semibold text-brand hover:underline dark:text-brand-lighter">
            Open planner ↗
          </a>
        </div>

        {!boothDesign && !boothBackdrop ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            The couple hasn&apos;t made a photo-booth selection yet.
          </p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2">
            {/* Backdrop */}
            <div>
              <h3 className="label-xs mb-2">Backdrop</h3>
              {boothBackdrop ? (
                <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-white/10">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={boothBackdrop.image_url} alt={boothBackdrop.name} className="h-56 w-full object-cover" />
                  <div className="p-2.5 text-sm font-semibold text-zinc-800 dark:text-zinc-100">{boothBackdrop.name}</div>
                </div>
              ) : (
                <p className="text-sm text-zinc-400 dark:text-zinc-600">No backdrop selected.</p>
              )}
            </div>

            {/* Design */}
            <div>
              <h3 className="label-xs mb-2">Photo-strip design</h3>
              {boothDesign?.src ? (
                <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-white/10">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={boothDesign.src} alt="Selected design" className="h-56 w-full bg-white object-contain dark:bg-zinc-900" />
                  <div className="flex items-center justify-between gap-2 p-2.5">
                    <div className="text-xs text-zinc-500">
                      {[boothDesign.no_of_images, boothDesign.layout_size].filter(Boolean).join(" · ") || "Design"}
                    </div>
                    {boothDesign.post_url && (
                      <a
                        href={boothDesign.post_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-primary shrink-0 px-3 py-1.5 text-xs"
                      >
                        Open in TemplatesBooth ↗
                      </a>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-zinc-400 dark:text-zinc-600">No design selected.</p>
              )}
            </div>
          </div>
        )}

        {boothSel?.updated_at && (
          <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-600">
            Last updated {new Date(boothSel.updated_at).toLocaleString()}
            {boothPickedBy ? ` by ${boothPickedBy}` : ""}
          </p>
        )}
      </div>
    </div>
  );

  const commsTab = (
    <div className="space-y-4">
      <ScheduledComms
        eventId={id}
        items={scheduledItems}
        canEdit={canEditComms}
        commsPaused={commsPaused}
        tagGroups={commsTagGroups}
        socialLinks={commsSocial}
      />
      <EventAppNotifications
        runs={(appNotifRuns ?? []) as {
          id: string;
          template_id: string;
          trigger_key: string;
          status: string;
          created_at: string;
          app_notification_templates?: { name: string } | { name: string }[] | null;
        }[]}
        log={(appNotifLog ?? []) as {
          id: string;
          title: string;
          status: string;
          audience_role: string;
          queued_at: string;
          sent_at: string | null;
          template_id: string | null;
        }[]}
      />
      <EventComms
        eventId={id}
        threads={commsThreads}
        startable={commsStartable}
        docs={(eventDocs ?? []).filter((d) => d.status !== "void").map((d) => ({ id: d.id, title: d.title }))}
      />
    </div>
  );

  if (eventPageV2) {
    // Readiness open items feed the Planning amber badge. A run_of_show_ready
    // workflow step mirrors the same checklist, so it is not counted twice.
    const v2Counts = workflowBundle.enabled
      ? badgeCountsForOpenSteps((workflowView?.steps ?? []).filter((s) => s.step.auto_check !== "run_of_show_ready"))
      : {};
    if (readinessOpen > 0) {
      v2Counts.planning = (v2Counts.planning ?? 0) + readinessOpen;
    }
    const badgeFor = (t: EventV2Tab) => v2Counts[t];
    const dateLong = dateObj
      ? dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
      : "Date not set";
    const timesLabel = [
      event.setup_time ? `Setup ${fmtTime(event.setup_time)}` : null,
      event.start_time || event.end_time ? `${fmtTime(event.start_time)} – ${fmtTime(event.end_time)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const venueLabel = event.venue
      ? `${event.venue.name}${event.venue.city ? ` · ${event.venue.city}${event.venue.state ? `, ${event.venue.state}` : ""}` : ""}`
      : null;
    const headerMeta = [
      timesLabel || null,
      venueLabel,
      event.guest_count != null ? `${event.guest_count} guests` : null,
    ].filter(Boolean) as string[];

    const menuItemClass =
      "flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-black/[0.04] dark:hover:bg-white/[0.06]";
    const eventMenu = (
      <>
        {event.archived_at ? (
          canArchive ? (
            <form action={unarchiveEvent.bind(null, id)}>
              <button className={`${menuItemClass} text-zinc-700 dark:text-zinc-200`}>Unarchive event</button>
            </form>
          ) : null
        ) : (
          <>
            {canArchive && (
              <ConfirmCodeButton
                action={archiveEvent.bind(null, id)}
                label="Archive event"
                triggerClassName={`${menuItemClass} text-amber-700 dark:text-amber-300`}
                title="Archive this event?"
                description="Archiving stops all automations for this event and removes it from active lists. You can unarchive it later."
                confirmLabel="Archive event"
                variant="warn"
              />
            )}
            {canDelete && (
              <span className="flex w-full items-center">
                <ConfirmCodeButton
                  action={deleteEvent.bind(null, id)}
                  label="Delete event"
                  triggerClassName={`${menuItemClass} flex-1 text-red-600 dark:text-red-400`}
                  title="Permanently delete this event?"
                  description="This permanently deletes the event and ALL its data — payments, documents, notes, staffing. This cannot be undone."
                  confirmLabel="Delete forever"
                  variant="danger"
                />
                <span className="pointer-events-none -ml-2 pr-3 text-[11px] text-zinc-400">Needs a code</span>
              </span>
            )}
          </>
        )}
      </>
    );

    const stageView = workflowBundle.enabled && workflowView?.currentStage ? workflowView : null;
    const primaryHelperIsCrew =
      !!primaryHelperForStage &&
      isCrewSendHelper({
        actions: (primaryHelperForStage as { actions?: Parameters<typeof isCrewSendHelper>[0]["actions"] }).actions,
      });
    const primaryHelperForOverview =
      primaryHelperForStage && !primaryHelperIsCrew
        ? {
            id: primaryHelperForStage.id as string,
            button_text: (primaryHelperForStage as { button_text?: string }).button_text ?? primaryHelperForStage.title,
            title: primaryHelperForStage.title as string,
          }
        : null;

    const evDates = event as unknown as {
      quote_sent_date?: string | null;
      contract_signed_date?: string | null;
    };
    const customValues = new Map((customDates ?? []).map((cd) => [cd.definition_id, cd.value as string | null]));
    const venueForFacts = event.venue as { name?: string; address?: string | null; city?: string | null; state?: string | null } | null;
    const clientForFacts = primaryClient as { id?: string; cell_phone?: string | null; email?: string | null } | null;
    const crewRows = ((staff ?? []) as Array<{
      id: string;
      role: string | null;
      notified_at?: string | null;
      confirmed_at?: string | null;
      employee?: { first_name?: string; last_name?: string; stage_name?: string } | null;
    }>).map((s) => ({
      id: s.id,
      role: s.role,
      name: staffDisplayName(s.employee ?? {}),
      notified_at: s.notified_at ?? null,
      confirmed_at: s.confirmed_at ?? null,
    }));

    const overviewContent = (
      <div className="space-y-5">
        <EventOverviewTab
          eventId={id}
          workflowEnabled={!!stageView}
          stageItems={stageView ? stageTrackerStates(stageView.stages, stageView.currentStage) : []}
          stageNotes={
            stageView
              ? Object.fromEntries(
                  stageView.stages
                    .filter((s) => s.is_active)
                    .map((s) => [s.id, s.id === stageView.currentStage?.id ? "Current" : ""]),
                )
              : undefined
          }
          nextStep={
            stageView && stageView.currentStage
              ? (() => {
                  const present = nextStepPresentation({
                    steps: stageView.steps,
                    eventDate: event.event_date,
                    todayYmd: workflowToday,
                    stageName: stageView.currentStage.name,
                    workflowName: stageView.workflow.name,
                    workflowDescription: stageView.workflow.description,
                  });
                  return {
                    stage: stageView.currentStage,
                    stageIndex: Math.max(0, stageView.currentIndex),
                    stageCount: stageView.stages.filter((s) => s.is_active).length,
                    steps: stageView.steps,
                    eventDate: event.event_date,
                    todayYmd: workflowToday,
                    headline: present.headline,
                    subhead: present.subhead,
                    primaryHelper: primaryHelperForOverview,
                  };
                })()
              : null
          }
          showLegacyChecklist={workflowBundle.showLegacyChecklist}
          legacyChecklist={<SigningChecklist missing={missingSigning} />}
          keyFacts={{
            when: [dateLong, timesLabel].filter(Boolean).join(" · "),
            where: venueForFacts?.name ?? "No venue yet",
            whereDetail: venueForFacts
              ? [venueForFacts.address, venueForFacts.city, venueForFacts.state].filter(Boolean).join(", ") || null
              : null,
            guests: event.guest_count != null ? `${event.guest_count} guests` : "Guests —",
            eventType: event.event_type?.name ?? "—",
            packageName: event.package?.name ?? "No package",
            addons: addonRows.map((ea) => `${ea.addon?.name ?? "Add-on"}${ea.quantity > 1 ? ` ×${ea.quantity}` : ""}`),
            clientName: primaryClientName ?? "—",
            clientOrg: primaryOrg,
            clientPhone: clientForFacts?.cell_phone ?? null,
            clientEmail: clientForFacts?.email ?? null,
            clientId: clientForFacts?.id ?? event.client_id ?? null,
            salesperson: event.salesperson
              ? `${event.salesperson.first_name} ${event.salesperson.last_name}`.trim()
              : "—",
            source: event.inquiry_source?.name ?? "—",
          }}
          editDrawer={{
            saveDetails: updateEventDetails.bind(null, id),
            saveDates: updateBookingDates.bind(null, id),
            addDateField: addCustomDateField.bind(null, id),
            fields: {
              name: event.name ?? "",
              event_type_id: event.event_type_id,
              event_date: event.event_date,
              setup_time: event.setup_time,
              start_time: event.start_time,
              end_time: event.end_time,
              guest_count: event.guest_count,
              venue_id: event.venue_id,
            },
            // Same four columns updateBookingDates writes, plus custom_<id> dates.
            bookingDates: [
              { name: "initial_contact_date", label: "Initial contact", value: event.initial_contact_date },
              { name: "contract_sent_date", label: "Contract sent", value: event.contract_sent_date },
              { name: "contract_due_date", label: "Contract due", value: event.contract_due_date },
              { name: "booked_date", label: "Date booked", value: bookedDate ?? null },
              ...(dateDefs ?? []).map((d) => ({
                name: `custom_${d.id}`,
                label: d.name as string,
                value: customValues.get(d.id) ?? null,
              })),
            ],
            venue: event.venue && event.venue_id ? { id: event.venue_id, name: event.venue.name } : null,
            eventTypes: (eventTypes ?? []).map((t) => ({ id: t.id as string, name: t.name as string })),
          }}
          moneySummary={{ hidden: financialsHidden, paid, total, balance }}
          crew={crewRows}
          timeline={[
            { label: "Initial contact", date: event.initial_contact_date },
            { label: "Quote sent", date: evDates.quote_sent_date ?? null },
            { label: "Contract sent", date: event.contract_sent_date },
            { label: "Contract signed", date: evDates.contract_signed_date ?? null },
            { label: "Date booked", date: bookedDate ?? null },
          ]}
          recentActivity={(eventLogs ?? []).slice(0, 5).map((l) => ({
            id: l.id as string,
            created_at: l.created_at as string,
            actor: l.actor as string,
            action: l.action as string,
          }))}
          activityHref={`/events/${id}?tab=activity`}
          pinnedImportNote={event.internal_notes ?? null}
          notes={internalNotes as { id: string; body: string; created_at: string; author_name?: string | null }[]}
          addNote={addNoteBound}
          updateNote={updateEventNote.bind(null, id)}
          deleteNote={deleteEventNote.bind(null, id)}
        />
        <div className="card p-5">
          <h2 className="card-title">Booking status</h2>
          <BookingInfoEditor
            current={{
              statusId: event.status_id,
              sourceId: event.inquiry_source_id,
              sourceName: event.inquiry_source?.name ?? null,
              salespersonId: event.salesperson_id,
              salespersonName: event.salesperson
                ? `${event.salesperson.first_name} ${event.salesperson.last_name}`
                : null,
              pointOfContactId: (event as unknown as { point_of_contact_employee_id?: string | null }).point_of_contact_employee_id ?? null,
            }}
            statuses={statuses ?? []}
            sources={inquirySources ?? []}
            salespeople={(employees ?? []).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}`.trim() }))}
            pointsOfContact={(employees ?? []).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}`.trim() }))}
            save={updateBookingInfo.bind(null, id)}
          />
        </div>
      </div>
    );

    // Stacked for the Money tab sidebar (EventMoneyTab forces full-width controls).
    const moneyAddPaymentForm = (
      <form action={addPaymentBound} className="mb-3 flex flex-col gap-2">
        <input
          type="number"
          step="0.01"
          name="amount"
          placeholder="Amount"
          required
          defaultValue={autofillAmount !== undefined ? autofillAmount.toFixed(2) : undefined}
          className="input w-full"
        />
        <select name="method" className="input w-full">
          {methodOptions.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select name="reason" defaultValue={prefillReason} className="input w-full">
          <option value="">— Reason —</option>
          {reasonOptions.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        {payerModelEnabled && billingPartnerForForm && (
          <div>
            <label className="label-xs">Received from</label>
            <select name="payer" defaultValue="" className="input w-full">
              <option value="">Auto (by method)</option>
              <option value="client">Client</option>
              <option value="venue">{billingPartnerForForm.name}</option>
            </select>
            <input type="hidden" name="billing_partner_id" value={billingPartnerForForm.id} />
          </div>
        )}
        <input type="date" name="paid_at" className="input w-full" />
        <SaveButton className="btn-ghost w-full px-4 py-2 text-xs" savedLabel="Added">Add Payment</SaveButton>
      </form>
    );

    const moneyContent = (
      <div className="space-y-5">
        {moneyTabModel ? (
          <EventMoneyTab
            totals={{
              total,
              collected: paid,
              balance,
              clientBalance: payerMoney?.split.clientBalance ?? null,
              venueBalance: payerMoney?.split.venueBalance ?? null,
              venueLabel: billingPartnerForForm?.name ?? "Venue",
              payerModelOn: payerModelEnabled,
            }}
            afterTotals={
              <>
                {schedSplit && (
                  <ScheduleRebalance
                    key={`${total}-${scheduleSum}`}
                    eventId={id}
                    total={total}
                    scheduleSum={scheduleSum}
                    locked={schedSplit.locked}
                    open={schedSplit.open}
                  />
                )}
                {!financialsHidden && (
                  <CopyPaymentLink url={buildPayUrl(event.pay_token)} closed={payLinkClosed} />
                )}
              </>
            }
            pkg={{
              id: event.package_id,
              name: event.package?.name ?? null,
              versionNo: pinnedVersionNo ?? null,
              hours: (event.package as { included_hours?: number | null } | null)?.included_hours ?? null,
              overtimeHourly: overtimeHourlyRate,
              price: Number(pkgPrice) || 0,
              payer: payerMoney?.packagePayer ?? null,
              fillsBoxes: moneyTabModel.fillsBoxes,
            }}
            boxes={moneyTabModel.boxes}
            emptyBoxes={moneyTabModel.emptyBoxes}
            payments={(payments ?? []).map((p: Payment) => ({
              id: p.id,
              paidAt: p.paid_at,
              method: p.method,
              amount: Number(p.amount) || 0,
              status: p.status,
              reason: p.reason ?? null,
              payer: (payerMoney?.payments.find((x) => x.id === p.id)?.payer as "client" | "venue" | undefined) ?? null,
              notes: p.notes ?? null,
            }))}
            profit={moneyTabModel.profit}
            canEdit={canEditEvents}
            canRecordVenueCheck={canEditEvents && payerModelEnabled && !!billingPartnerForForm}
            feeFields={feeEditFields}
            saveFees={updateEventFinancials.bind(null, id)}
            packageDescription={event.package ? pkgDescription ?? null : null}
            packageDescriptionEditor={event.package ? packageDescriptionEditor : null}
            addonControls={Object.fromEntries(addonRows.map((ea) => [ea.id, addonEditControls(ea)]))}
            scheduleBlock={<div className="card p-5">{scheduleSection}</div>}
            pendingPaymentsNotice={pendingPaymentsNotice || null}
            paymentControls={Object.fromEntries(
              (payments ?? []).map((p: Payment) => [
                p.id,
                <div key={p.id} className="flex flex-wrap items-start justify-between gap-3">
                  {paymentEditDetails(p)}
                  {p.status === "pending" && pendingPaymentActions(p)}
                </div>,
              ]),
            )}
            removedPaymentsBlock={removedPaymentsBlock || null}
            catalogAddons={catalogAddonsForBoxes}
            packagesList={(packagesList ?? []).map((p) => ({
              id: p.id,
              name: p.name,
              default_price: (p as { default_price?: number }).default_price,
            }))}
            eventId={id}
            currentPackageId={event.package_id}
            addAddonAction={addEventAddon.bind(null, id)}
            addPaymentForm={moneyAddPaymentForm}
            recordVenueCheckForm={
              billingPartnerForForm ? (
                <RecordVenueCheckButton
                  action={recordVenueCheckForEvent.bind(null, id)}
                  partnerId={billingPartnerForForm.id}
                  defaultAmount={payerMoney?.split.venueBalance}
                />
              ) : null
            }
            expensesBlock={expensesInner}
            tripsBlock={tripsBlock}
          />
        ) : (
          financialsTab
        )}
      </div>
    );

    const v2ClientTab = (
      <EventClientTab
        eventId={id}
        cards={(eventClients ?? []).flatMap((ec) => {
          const c = ec.client as {
            id: string;
            first_name: string;
            last_name: string;
            cell_phone: string | null;
            email: string | null;
            mailing_address: string | null;
          } | null;
          if (!c) return [];
          const notesForClient = (clientNotes ?? []).filter((n) => n.client_id === c.id);
          return [
            {
              eventClientId: ec.id,
              role: ec.role,
              isPrimary: !!ec.is_primary,
              isContractHolder: !!(ec as { is_contract_holder?: boolean }).is_contract_holder,
              client: c,
              conversationId: convByClientId.get(c.id) ?? null,
              notes: notesForClient.map((n) => ({
                id: n.id as string,
                body: n.body as string,
                created_at: n.created_at as string,
                author_name: (n as { author_name?: string | null }).author_name,
              })),
              addNote: addClientNote.bind(null, id, c.id),
              actions: (
                <div className="flex shrink-0 flex-wrap gap-2 text-xs">
                  <form action={toggleContractHolder.bind(null, id, ec.id, !(ec as { is_contract_holder?: boolean }).is_contract_holder)}>
                    <button className="min-h-11 font-semibold text-emerald-700 hover:underline dark:text-emerald-400">
                      {(ec as { is_contract_holder?: boolean }).is_contract_holder ? "Unset holder" : "Mark holder"}
                    </button>
                  </form>
                  {!ec.is_primary && (
                    <form action={setPrimaryEventClient.bind(null, id, ec.id)}>
                      <button className="min-h-11 font-semibold text-brand hover:underline dark:text-brand-lighter">Make Primary</button>
                    </form>
                  )}
                  {c.email && (
                    <InviteToXosButton
                      eventId={id}
                      clientId={c.id}
                      hasLogin={clientIdsWithLogin.has(c.id)}
                      action={inviteEventClientToXos}
                    />
                  )}
                  {canRemove && !ec.is_primary && (
                    <form action={removeEventClient.bind(null, id, ec.id)}>
                      <button className="min-h-11 font-semibold text-red-600 hover:underline dark:text-red-400">Remove</button>
                    </form>
                  )}
                </div>
              ),
            },
          ];
        })}
        attachExisting={addEventClient.bind(null, id)}
        createAndAttach={createClientAndAttach.bind(null, id)}
      />
    );

    const v2FilesTab = (
      <EventFilesTab
        eventId={id}
        contractStatus={{
          quoteSent: evDates.quote_sent_date ?? null,
          contractSent: event.contract_sent_date,
          contractSigned: evDates.contract_signed_date ?? null,
          contractDue: event.contract_due_date,
          latestDocStatus: (eventDocs ?? [])[0]?.status ?? null,
        }}
        docs={(eventDocs ?? []).map((d) => ({
          id: d.id,
          title: d.title,
          status: d.status,
          created_at: d.created_at,
          signed_at: d.signed_at,
          signer_name: d.signer_name,
          visible_to_client: !!d.visible_to_client,
          access_token: d.access_token,
        }))}
        docTemplates={(docTemplates ?? []).map((t) => ({
          id: t.id as string,
          name: t.name as string,
          doc_type: t.doc_type as string,
        }))}
        viewsByDoc={viewsByDoc}
        fileLabels={(fileLabels ?? []) as { id: string; name: string }[]}
        files={(eventFiles ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          created_at: f.created_at,
          size_bytes: f.size_bytes,
          source: (f.source as string | null) ?? "upload",
          label_id: f.label_id ?? null,
          url: fileLinks.get(f.id),
        }))}
        contractNotes={contractNotes.map((n) => ({
          id: n.id as string,
          body: n.body as string,
          created_at: n.created_at as string,
          author_name: (n as { author_name?: string | null }).author_name,
        }))}
        addContractNote={addContractNote.bind(null, id)}
        updateNote={updateEventNote.bind(null, id)}
        deleteNote={deleteEventNote.bind(null, id)}
        links={{
          vibo_link: cf.vibo_link ?? "",
          gdrive_timeline: cf.gdrive_timeline ?? "",
          gdrive_folder: cf.gdrive_folder ?? "",
          photobooth_gallery: cf.photobooth_gallery ?? "",
        }}
        saveLinks={updateEventLinks.bind(null, id)}
      />
    );

    const tabSpecs: EventV2TabSpec[] = [
      { id: "overview", content: overviewContent },
      {
        id: "client",
        badge: badgeFor("client"),
        content: v2ClientTab,
      },
      { id: "money", badge: badgeFor("money"), content: moneyContent },
      {
        id: "crew",
        badge: badgeFor("crew"),
        content: crewGearTab ?? (
          <div className="space-y-5">
            {staffTab}
            <div className="grid gap-5 lg:grid-cols-2">{venueCard}</div>
            {vendorsTab}
            {logisticsTab}
          </div>
        ),
      },
      {
        id: "planning",
        badge: badgeFor("planning"),
        content: (
          <EventPlanningTab
            eventId={id}
            source={resolvedSource}
            sourceColumnReady={planningSourceColumnReady}
            canEdit={planningPerms.canEdit}
            canManageAppAccess={planningPerms.canManageAppAccess}
            dayOf={dayOfMoments}
            crew={hubStaff.map((s) => ({ role: s.role, employee: s.employee }))}
            sourceTools={
              resolvedSource === "vibo" ? (
                <div className="space-y-5" id="vibo">
                  <div className="card p-4 sm:p-5">
                    <h2 className="card-title">Vibo</h2>
                    <p className="mt-1 text-sm text-zinc-500">
                      This couple plans in Vibo.{" "}
                      {viboLink ? (
                        <a href={viboLink} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                          Open Vibo
                        </a>
                      ) : (
                        "Add the Vibo event link under Files or the source tools below."
                      )}
                    </p>
                    {planningPerms.canEdit && (
                      <form action={uploadEventFileForm.bind(null, id)} className="mt-3 flex flex-wrap items-center gap-2">
                        <input type="file" name="file" accept="application/pdf" required className={fileInputClass} />
                        <button className="btn-ghost px-3 py-1.5 text-xs">Upload Vibo export (PDF)</button>
                      </form>
                    )}
                    {viboFiles.length > 0 && (
                      <ul className="mt-3 space-y-1 text-xs">
                        {viboFiles.map((f) => (
                          <li key={f.id as string}>
                            {fileLinks.get(f.id as string) ? (
                              <a href={fileLinks.get(f.id as string)} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                                {f.name as string}
                              </a>
                            ) : (
                              <span>{f.name as string}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-3 text-xs text-zinc-500">
                      Drive folder, timeline, and gallery links live on the{" "}
                      <a href={`/events/${id}?tab=files`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                        Files
                      </a>{" "}
                      tab.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  {plannerCard}
                  {resolvedSource === "xos" && planningSeeded && (
                    <div className="card p-4 sm:p-5">
                      <p className="text-sm text-zinc-500">
                        {plannerSectionCount} moment{plannerSectionCount === 1 ? "" : "s"} · {plannerSongCount} song
                        {plannerSongCount === 1 ? "" : "s"} in the in-house planner.
                        {demoMode ? " (sample data, not real client prep)" : ""}
                      </p>
                      <EventSectionNotes eventId={id} sections={plannerNoteSections} canEdit={planningPerms.canEdit} />
                    </div>
                  )}
                  {resolvedSource === "xos" && plannerPlaylists.length > 0 && <EventPlaylistsPanel playlists={plannerPlaylists} />}
                  {resolvedSource == null && (
                    <div className="card p-4 sm:p-5">
                      <p className="text-sm text-zinc-500">
                        No planner yet. The in-house planner seeds when the couple starts onboarding, or upload a Vibo/timeline PDF to work from.
                      </p>
                      {planningPerms.canEdit && (
                        <form action={uploadEventFileForm.bind(null, id)} className="mt-3 flex flex-wrap items-center gap-2">
                          <input type="file" name="file" accept="application/pdf" required className={fileInputClass} />
                          <button className="btn-ghost px-3 py-1.5 text-xs">Upload a timeline PDF</button>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )
            }
            doNotPlay={
              resolvedSource === "xos" || doNotPlaySongs.length > 0 || doNotPlayText ? (
                <DoNotPlayPanel eventId={id} text={doNotPlayText} songs={doNotPlaySongs} canEdit={planningPerms.canEdit} />
              ) : null
            }
            snapshot={{ packageName: pkgName, addons: hubAddons }}
            otherSourceLink={
              resolvedSource === "xos" && viboLink ? (
                <p className="text-xs text-zinc-500">
                  Also has a{" "}
                  <a href={viboLink} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                    Vibo link
                  </a>
                  .
                </p>
              ) : resolvedSource === "vibo" && planningSeeded ? (
                <p className="text-xs text-zinc-500">
                  Also has{" "}
                  <a href={`/portal/plan/${id}`} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                    XOS Planner
                  </a>{" "}
                  data.
                </p>
              ) : null
            }
            appAccess={{
              needsSetup: appNeedsSetup,
              loadError: !appNeedsSetup && appInviteError ? "Couldn't load app invites." : null,
              members: appMembers.map((m) => ({
                ...m,
                lastActiveAt: lastActiveByClient[m.clientId] ?? null,
              })),
              invites: appInvites,
              maskedLinks: joinLinkState.links.map((l) => ({
                role: l.role,
                masked: maskJoinLink(l.url),
                expiresAt: l.expiresAt,
              })),
              linksNeedSetup: joinLinkState.setup,
              linksError: joinLinkState.error,
              demoMode,
            }}
            guestReports={want("notes") ? <EventModerationPanel eventId={id} /> : null}
            planningCall={
              <div className="space-y-3">
                {planningMeetingUrl && (
                  <div className="card p-4 sm:p-5">
                    <p className="text-sm text-zinc-600 dark:text-zinc-300">
                      Book the planning call:{" "}
                      <a href={planningMeetingUrl} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                        Open booking link
                      </a>
                    </p>
                  </div>
                )}
                <EventFireflies eventId={id} meetings={ffMeetings} unlinked={ffUnlinked} canEdit={planningPerms.canEdit} configured={firefliesConfigured()} />
              </div>
            }
            internalNotes={internalNotesCard}
          />
        ),
      },
      {
        id: "messages",
        badge: badgeFor("messages"),
        content: (
          <EventMessagesTab
            eventId={id}
            scheduledItems={scheduledItems}
            canEditComms={canEditComms}
            commsPaused={commsPaused}
            onTogglePause={setEventCommsPaused.bind(null, id, !commsPaused)}
            tagGroups={commsTagGroups}
            socialLinks={commsSocial}
            appNotifRuns={
              (appNotifRuns ?? []) as {
                id: string;
                template_id: string;
                trigger_key: string;
                status: string;
                created_at: string;
                app_notification_templates?: { name: string } | { name: string }[] | null;
              }[]
            }
            appNotifLog={
              (appNotifLog ?? []) as {
                id: string;
                title: string;
                status: string;
                audience_role: string;
                queued_at: string;
                sent_at: string | null;
                template_id: string | null;
              }[]
            }
            threads={commsThreads}
            startable={commsStartable}
            docs={(eventDocs ?? []).filter((d) => d.status !== "void").map((d) => ({ id: d.id, title: d.title }))}
          />
        ),
      },
      {
        id: "files",
        badge: badgeFor("files"),
        content: v2FilesTab,
      },
      {
        id: "activity",
        badge: badgeFor("activity"),
        content: (
          <EventActivityTab
            logs={(eventLogs ?? []).map((l) => ({
              id: l.id as string,
              created_at: l.created_at as string,
              actor: l.actor as string,
              action: l.action as string,
            }))}
            actors={
              activityActors.length
                ? activityActors
                : [
                    ...new Set(
                      (eventLogs ?? [])
                        .map((l) => l.actor as string)
                        .filter(Boolean),
                    ),
                  ].sort((a, b) => a.localeCompare(b))
            }
            filter={activityFilterUsed}
            total={activityTotal}
            basePath={`/events/${id}`}
            timeZone={workflowSettings?.timezone || "America/New_York"}
          />
        ),
      },
      ...(hasPhotobooth ? ([{ id: "photobooth", content: photoboothTab }] as EventV2TabSpec[]) : []),
    ];

    return (
      <div className="max-w-[1700px]">
        {/* Solid background on purpose: backdrop-filter would trap the fixed
            modals (Actions confirm, Archive/Delete) inside the header. */}
        <div className="z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white px-4 pt-4 pb-3 dark:border-white/[0.08] dark:bg-[#0b0913] md:sticky md:top-14 md:-mx-6 md:-mt-6 md:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-4">
              <EventDateBadge date={event.event_date} events={sameDayEvents} currentEventId={event.id} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="min-w-0 truncate text-lg font-bold text-zinc-900 dark:text-white">
                    {event.name || "(unnamed event)"}
                    {eventNumber && (
                      <span className="ml-2 text-xs font-semibold text-zinc-400 dark:text-zinc-600">#{eventNumber}</span>
                    )}
                  </h1>
                  {event.status && (
                    <span
                      className="status-chip px-2.5 py-1 text-xs"
                      style={{ backgroundColor: event.status.color, color: event.status.text_color }}
                    >
                      {event.status.name}
                    </span>
                  )}
                  {event.archived_at && (
                    <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-900 dark:bg-amber-500/30 dark:text-amber-200">
                      Archived
                    </span>
                  )}
                  {demoMode && (
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                      Demo Mode
                    </span>
                  )}
                  <form action={setEventCommsPaused.bind(null, id, !commsPaused)}>
                    <button
                      title={
                        commsPaused
                          ? "Automated client emails & texts are paused for this event. Click to resume."
                          : "Automated client emails & texts are active for this event. Click to pause."
                      }
                      className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                        commsPaused
                          ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
                          : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                      }`}
                    >
                      Auto messages {commsPaused ? "off" : "on"}
                    </button>
                  </form>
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
                <PhoneQuickActions
                  phone={(primaryClient as { cell_phone?: string | null } | null)?.cell_phone ?? null}
                  directionsUrl={
                    event.venue
                      ? mapsSearchUrl({
                          address: (event.venue as { address?: string | null }).address,
                          city: event.venue.city,
                          state: event.venue.state,
                          zip: (event.venue as { zip?: string | null }).zip,
                          name: event.venue.name,
                        })
                      : null
                  }
                />
              </div>
            </div>
            <div className="hidden w-full shrink-0 md:block md:w-auto">
              <BookingHelperBar
                variant="header"
                eventId={id}
                statusId={event.status_id}
                statusName={event.status?.name ?? null}
                helpers={helpersWithSummary}
                ranHelperIds={(helperRuns ?? []).map((r) => r.helper_id)}
                hasPayments={approvedPayments.length > 0}
                primaryHelperId={workflowBundle.enabled ? workflowView?.primaryHelperId ?? null : null}
                eventMenu={eventMenu}
                statuses={statusOptions}
                financialsHidden={financialsHidden}
                lookups={helperLookups}
                commsPaused={commsPaused}
                onToggleComms={setEventCommsPaused.bind(null, id, !commsPaused)}
                statusAutomations={statusAutomations}
              />
            </div>
          </div>
        </div>

        {demoMode && <DemoModeBanner className="mb-4" />}

        <EventTabsV2 tabs={tabSpecs} active={activeTab} basePath={`/events/${id}`} />

        {/* Phone sticky footer (mockup 08): primary + Actions; desktop keeps them in the header.
            Solid background for the same reason as the header: backdrop-filter would trap the
            fixed confirm dialogs inside this bar. */}
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] md:hidden dark:border-white/10 dark:bg-[#0b0913]">
          <BookingHelperBar
            variant="header"
            eventId={id}
            statusId={event.status_id}
            statusName={event.status?.name ?? null}
            helpers={helpersWithSummary}
            ranHelperIds={(helperRuns ?? []).map((r) => r.helper_id)}
            hasPayments={approvedPayments.length > 0}
            primaryHelperId={workflowBundle.enabled ? workflowView?.primaryHelperId ?? null : null}
            eventMenu={eventMenu}
            assignHelperAnchors={false}
            menuPlacement="up"
            statuses={statusOptions}
            financialsHidden={financialsHidden}
            lookups={helperLookups}
            commsPaused={commsPaused}
            onToggleComms={setEventCommsPaused.bind(null, id, !commsPaused)}
            statusAutomations={statusAutomations}
          />
        </div>
        <div className="h-[calc(6rem+env(safe-area-inset-bottom))] md:hidden" aria-hidden />
      </div>
    );
  }

  return (
    <div className="max-w-[1700px]">
      {/* ---------- STICKY HEADER ---------- */}
      <div className="sticky top-14 z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white/85 px-4 pt-4 pb-3 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#0b0913]/90 md:-mx-6 md:-mt-6 md:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <EventDateBadge date={event.event_date} events={sameDayEvents} currentEventId={event.id} />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold text-zinc-900 dark:text-white">
                {event.name || "(unnamed event)"}
                {eventNumber && <span className="ml-2 text-xs font-semibold text-zinc-400 dark:text-zinc-600">#{eventNumber}</span>}
                {event.archived_at && (
                  <span className="ml-2 rounded bg-amber-200 px-1.5 py-0.5 align-middle text-[11px] font-semibold uppercase tracking-wide text-amber-900 dark:bg-amber-500/30 dark:text-amber-200">
                    Archived
                  </span>
                )}
                {demoMode && (
                  <span className="ml-2 rounded bg-amber-500 px-1.5 py-0.5 align-middle text-[11px] font-semibold uppercase tracking-wide text-white">
                    Demo Mode
                  </span>
                )}
              </h1>
              <p className="text-xs text-zinc-500">
                Event Date:{" "}
                <span className="text-zinc-700 dark:text-zinc-300">
                  {dateObj
                    ? dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
                    : "not set"}
                </span>
              </p>
              <p className="text-xs text-zinc-500">
                Client: <span className="text-zinc-700 dark:text-zinc-300">{primaryClientName ?? "—"}</span>
                {primaryOrg && (
                  <>
                    {" "}· Organization: <span className="text-zinc-700 dark:text-zinc-300">{primaryOrg}</span>
                  </>
                )}
              </p>
              <p className="text-xs text-zinc-500">
                Venue:{" "}
                <span className="text-zinc-700 dark:text-zinc-300">
                  {event.venue ? `${event.venue.name}${event.venue.city ? ` - ${event.venue.city}, ${event.venue.state ?? ""}` : ""}` : "—"}
                </span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {event.status && (
              <span
                className="status-chip px-3 py-1.5 text-sm"
                style={{ backgroundColor: event.status.color, color: event.status.text_color }}
              >
                {event.status.name}
              </span>
            )}
            <span className="hidden rounded-lg border border-zinc-300 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.04] px-3 py-1.5 text-sm font-bold text-zinc-900 dark:text-white md:inline">
              {money(balance)} <span className="text-xs font-medium text-zinc-500">due</span>
            </span>
          </div>
        </div>
      </div>

      {demoMode && <DemoModeBanner className="mb-4" />}

      {workflowBundle.enabled && workflowView?.currentStage && (
        <>
          <StageTracker
            items={stageTrackerStates(workflowView.stages, workflowView.currentStage)}
            notes={Object.fromEntries(
              workflowView.stages
                .filter((s) => s.is_active)
                .map((s) => {
                  if (s.id === workflowView.currentStage?.id) return [s.id, "Current"];
                  return [s.id, ""];
                }),
            )}
          />
          <NextStepCard
            eventId={id}
            stage={workflowView.currentStage}
            stageIndex={Math.max(0, workflowView.currentIndex)}
            stageCount={workflowView.stages.filter((s) => s.is_active).length}
            steps={workflowView.steps}
            eventDate={event.event_date}
            todayYmd={workflowToday}
            {...(() => {
              const present = nextStepPresentation({
                steps: workflowView.steps,
                eventDate: event.event_date,
                todayYmd: workflowToday,
                stageName: workflowView.currentStage.name,
                workflowName: workflowView.workflow.name,
                workflowDescription: workflowView.workflow.description,
              });
              return { headline: present.headline, subhead: present.subhead };
            })()}
            primaryHelper={
              primaryHelperForStage
                ? {
                    id: primaryHelperForStage.id as string,
                    button_text: (primaryHelperForStage as { button_text?: string }).button_text ?? primaryHelperForStage.title,
                    title: primaryHelperForStage.title as string,
                  }
                : null
            }
          />
        </>
      )}

      {/* Quote-stage only when workflows flag is off (Phase 0 gate). */}
      {workflowBundle.showLegacyChecklist && <SigningChecklist missing={missingSigning} />}

      {schedSplit && (
        <ScheduleRebalance
          key={`${total}-${scheduleSum}`}
          eventId={id}
          total={total}
          scheduleSum={scheduleSum}
          locked={schedSplit.locked}
          open={schedSplit.open}
        />
      )}

      <BookingHelperBar
        eventId={id}
        statusId={event.status_id}
        helpers={helpersWithSummary}
        ranHelperIds={(helperRuns ?? []).map((r) => r.helper_id)}
        hasPayments={approvedPayments.length > 0}
      />

      {/* Payment link for office staff (hidden for venue-paid / hide_financials events;
          field staff never reach this page). Easy to tap on mobile next to helpers. */}
      {!financialsHidden && (
        <div className="mb-4">
          <CopyPaymentLink url={buildPayUrl(event.pay_token)} closed={payLinkClosed} />
        </div>
      )}

      {/* ---------- OVERVIEW PANELS ---------- */}
      <div className="mb-5 grid gap-4 lg:grid-cols-3">
        <div className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="card-title mb-0">Event Details</h2>
            {eventNumber && <span className="text-[10px] font-bold text-zinc-400 dark:text-zinc-600">EVENT ID: {eventNumber}</span>}
          </div>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-zinc-500">Type:</dt><dd>{event.event_type?.name ?? "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Name:</dt><dd className="truncate pl-3">{event.name || "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Setup:</dt><dd>{fmtTime(event.setup_time)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Times:</dt><dd>{fmtTime(event.start_time)} / {fmtTime(event.end_time)}</dd></div>
          </dl>
        </div>

        <div className="card p-4">
          <h2 className="card-title">Financials Overview</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-zinc-500">Package:</dt><dd className="truncate pl-3">{event.package?.name ?? "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Total Fee:</dt><dd className="font-semibold">{money(total)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Payments Received:</dt><dd className="text-emerald-600 dark:text-emerald-400">{money(paid)}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Outstanding Balance:</dt><dd className="font-bold text-zinc-900 dark:text-white">{money(balance)}</dd></div>
          </dl>
        </div>

        <div className="card p-4">
          <h2 className="card-title">Status Details</h2>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-zinc-500">Salesperson:</dt><dd>{event.salesperson ? `${event.salesperson.first_name} ${event.salesperson.last_name}` : "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-zinc-500">Inquiry Source:</dt><dd>{event.inquiry_source?.name ?? "—"}</dd></div>
          </dl>
          {event.status && (
            <div
              className="mt-3 rounded-lg py-1.5 text-center text-sm font-bold"
              style={{ backgroundColor: event.status.color, color: event.status.text_color }}
            >
              {event.status.name}
            </div>
          )}
        </div>
      </div>

      <div
        className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2 text-sm ${
          commsPaused
            ? "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40"
            : "border-zinc-200 bg-white/50 dark:border-white/10 dark:bg-white/[0.02]"
        }`}
      >
        <span className={commsPaused ? "text-amber-800 dark:text-amber-300" : "text-zinc-500"}>
          {commsPaused ? (
            <>⏸ Automated client emails &amp; texts are <strong>paused</strong> for this event. Staff notifications still work.</>
          ) : (
            <>Automated client emails &amp; texts are active for this event.</>
          )}
        </span>
        <form action={setEventCommsPaused.bind(null, id, !commsPaused)}>
          <button className={`px-3 py-1.5 text-xs ${commsPaused ? "btn-primary" : "btn-ghost"}`}>
            {commsPaused ? "Resume automated comms" : "Pause automated comms"}
          </button>
        </form>
      </div>

      <UrlTabs
        active={activeTab}
        basePath={`/events/${id}`}
        tabs={[
          { id: "client", label: "Client", badge: (eventClients ?? []).length, content: clientTab },
          { id: "details", label: "Details", content: detailsTab },
          { id: "booking", label: "Booking", content: bookingTab },
          { id: "financials", label: "Financials", badge: balance > 0 ? money(balance) : undefined, content: financialsTab },
          { id: "staff", label: "Staff", badge: (staff ?? []).length, content: staffTab },
          { id: "vendors", label: "Vendors", badge: vendorRows.length, content: vendorsTab },
          { id: "logistics", label: "Logistics", badge: equipRows.length ? `${packedCount}/${equipRows.length}` : undefined, content: logisticsTab },
          ...(hasPhotobooth
            ? [{ id: "photobooth", label: "Photo Booth", badge: boothDesign?.src ? "✓" : undefined, content: photoboothTab }]
            : []),
          { id: "documents", label: "Documents", badge: (eventDocs ?? []).length || undefined, content: documentsTab },
          {
            id: "comms",
            label: "Comms",
            badge: commsThreads.length || undefined,
            content: commsTab,
          },
          { id: "notes", label: "Planning / Notes", badge: openReportCount > 0 ? openReportCount : internalNotes.length || undefined, content: notesTab },
        ]}
      />

      <div className="mt-10 flex items-center justify-end gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
        {event.archived_at
          ? canArchive && (
              <form action={unarchiveEvent.bind(null, id)}>
                <button className="text-xs font-semibold text-zinc-600 hover:underline dark:text-zinc-300">
                  Unarchive Event
                </button>
              </form>
            )
          : (
            <>
              {canArchive && (
                <ConfirmCodeButton
                  action={archiveEvent.bind(null, id)}
                  label="Archive Event"
                  triggerClassName="text-xs font-semibold text-amber-700 hover:underline dark:text-amber-300"
                  title="Archive this event?"
                  description="Archiving stops all automations for this event and removes it from active lists. You can unarchive it later."
                  confirmLabel="Archive event"
                  variant="warn"
                />
              )}
              {canDelete && (
                <ConfirmCodeButton
                  action={deleteEvent.bind(null, id)}
                  label="Delete This Event"
                  triggerClassName="text-xs font-semibold text-red-600 hover:underline dark:text-red-400"
                  title="Permanently delete this event?"
                  description="This permanently deletes the event and ALL its data — payments, documents, notes, staffing. This cannot be undone."
                  confirmLabel="Delete forever"
                  variant="danger"
                />
              )}
            </>
          )}
      </div>
    </div>
  );
}
