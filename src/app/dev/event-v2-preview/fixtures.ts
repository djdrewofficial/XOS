/**
 * Synthetic review fixtures for /dev/event-v2-preview (EVENT_PAGE_V2_PREVIEW=1).
 * Fake names only — never production client data.
 */
import { evaluateSteps, nextStepPresentation } from "@/lib/workflows/evaluateSteps";
import type {
  EvaluatedStep,
  WorkflowEventFacts,
  WorkflowStageRow,
  WorkflowStepRow,
} from "@/lib/workflows/types";
import type { MoneyServiceBox, ProfitByService } from "@/lib/serviceBoxes/types";
import type { MoneyTabPackage, MoneyTabPayment, MoneyTabTotals } from "@/components/event-v2/EventMoneyTab";

export const TODAY_YMD = "2026-12-15";

export type PreviewEventKey = "villa" | "wedding" | "past";

export type PreviewEvent = {
  key: PreviewEventKey;
  id: string;
  number: string;
  name: string;
  status: { name: string; color: string; text_color: string };
  eventDate: string;
  setupTime: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  venueName: string;
  venueCity: string;
  venueState: string;
  venueAddress: string;
  packageName: string;
  eventType: string;
  client: {
    id: string;
    first: string;
    last: string;
    phone: string;
    email: string;
    org?: string;
  };
  salesperson: string;
  source: string;
  addons: string[];
  /** Venue-paid package + client add-on with venue check recorded. */
  venueBilled: boolean;
  totals: MoneyTabTotals;
  pkg: MoneyTabPackage;
  boxes: MoneyServiceBox[];
  payments: MoneyTabPayment[];
  profit: ProfitByService;
  moneySummary: { hidden: boolean; paid: number; total: number; balance: number };
  crew: Array<{
    id: string;
    role: string | null;
    name: string;
    notified_at: string | null;
    confirmed_at: string | null;
  }>;
  timeline: Array<{ label: string; date: string | null }>;
  notes: Array<{ id: string; body: string; created_at: string; author_name?: string | null }>;
  recentActivity: Array<{ id: string; created_at: string; actor: string; action: string }>;
  payLinkClosed: boolean;
  payUrl: string | null;
  canRecordVenueCheck: boolean;
  stages: WorkflowStageRow[];
  currentStageId: string;
  steps: EvaluatedStep[];
  headline: string;
  subhead: string;
  primaryHelper: { id: string; button_text: string; title: string } | null;
  badges: Partial<Record<string, number>>;
  payerModelOn: boolean;
  clientBalance: number | null;
  venueBalance: number | null;
};

const WF = "wf-preview";

function stage(id: string, name: string, position: number): WorkflowStageRow {
  return {
    id,
    workflow_id: WF,
    name,
    position,
    entry_status_group: position <= 1 ? "booked" : null,
    entry_timing_anchor: "event_date",
    entry_days_offset: null,
    primary_helper_id: null,
    is_active: true,
  };
}

function step(partial: Partial<WorkflowStepRow> & Pick<WorkflowStepRow, "id" | "name" | "stage_id">): WorkflowStepRow {
  return {
    position: 0,
    timing_anchor: "event_date",
    timing_days: null,
    timing_prior_step_id: null,
    owner: "office",
    completion: "auto",
    auto_check: null,
    helper_id: null,
    builtin_action: null,
    is_active: true,
    ...partial,
  };
}

function facts(base: {
  id: string;
  event_date: string;
  balance_due: number;
  deposit_value: number;
  payments_approved_total: number;
  client: WorkflowEventFacts["client"];
  payer_model_on?: boolean;
  client_balance?: number | null;
  venue_balance?: number | null;
  venue_label?: string | null;
  staff_all_confirmed?: boolean;
}): WorkflowEventFacts {
  return {
    id: base.id,
    event_date: base.event_date,
    booked_date: "2026-09-01",
    quote_sent_date: "2026-08-20",
    contract_sent_date: "2026-08-25",
    contract_signed_date: "2026-09-01",
    status_group: "booked",
    venue_id: "venue-1",
    event_type_id: "type-wedding",
    package_id: "pkg-1",
    package_category_id: null,
    inquiry_source_id: null,
    journey_type_id: null,
    workflow_id: WF,
    workflow_override: false,
    client: base.client,
    has_package: true,
    staff: [
      {
        notified_at: "2026-10-01",
        confirmed_at: base.staff_all_confirmed === false ? null : "2026-10-05",
        start_time: null,
        end_time: null,
        timesheet_status: null,
      },
    ],
    payments_approved_total: base.payments_approved_total,
    deposit_value: base.deposit_value,
    balance_due: base.balance_due,
    payer_model_on: !!base.payer_model_on,
    client_balance: base.client_balance ?? null,
    venue_balance: base.venue_balance ?? null,
    venue_label: base.venue_label ?? null,
    has_signed_document: true,
    has_run_of_show: false,
    equipment_count: 2,
    packed_equipment_count: 0,
    planner_started: true,
    planner_complete: false,
    run_of_show_ready: false,
  };
}

function presentSteps(
  steps: EvaluatedStep[],
  eventDate: string,
  stageName: string,
  subheadFallback: string,
): { steps: EvaluatedStep[]; headline: string; subhead: string } {
  const present = nextStepPresentation({
    steps,
    eventDate,
    todayYmd: TODAY_YMD,
    stageName,
    workflowName: "Wedding workflow",
    workflowDescription: subheadFallback,
  });
  return { steps, headline: present.headline, subhead: present.subhead };
}

const stagesBooked = [
  stage("st-lead", "Lead", 0),
  stage("st-quote", "Quote", 1),
  stage("st-booked", "Booked", 2),
  stage("st-planning", "Planning", 3),
  stage("st-event", "Event day", 4),
];

function moneySteps(stageId: string): WorkflowStepRow[] {
  return [
    step({
      id: "step-copy-pay",
      stage_id: stageId,
      name: "Copy pay link",
      position: 0,
      completion: "manual",
      auto_check: null,
      builtin_action: "copy_pay_link",
    }),
    step({
      id: "step-balance",
      stage_id: stageId,
      name: "Balance paid",
      position: 1,
      auto_check: "client_owes_zero",
      builtin_action: "copy_pay_link",
    }),
    step({
      id: "step-deposit",
      stage_id: stageId,
      name: "Deposit paid",
      position: 2,
      auto_check: "deposit_paid",
    }),
    step({
      id: "step-crew",
      stage_id: stageId,
      name: "Crew confirmed",
      position: 3,
      auto_check: "staff_confirmed",
    }),
  ];
}

function djBox(lines: MoneyServiceBox["lines"], crew: MoneyServiceBox["crew"] = []): MoneyServiceBox {
  return {
    categoryId: "cat-dj",
    name: "DJ / MC",
    slug: "dj",
    sortOrder: 1,
    lines,
    crew,
    gear: [{ id: "g1", name: "Main speaker case", quantity: 1 }],
    hasContent: true,
  };
}

export const PREVIEW_EVENTS: Record<PreviewEventKey, PreviewEvent> = {
  villa: (() => {
    const id = "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const eventDate = "2027-03-14";
    const client = {
      id: "c-maya",
      first: "Maya",
      last: "Chen",
      phone: "+13055550114",
      email: "maya.chen.demo@example.com",
    };
    const total = 4550;
    const paid = 2100;
    const balance = 2450;
    const steps = evaluateSteps({
      steps: moneySteps("st-booked"),
      event: facts({
        id,
        event_date: eventDate,
        balance_due: balance,
        deposit_value: 2100,
        payments_approved_total: paid,
        client: { first_name: client.first, last_name: client.last, email: client.email, cell_phone: client.phone },
        payer_model_on: true,
        client_balance: 0,
        venue_balance: 2450,
        venue_label: "Villa Toscana Miami",
        staff_all_confirmed: false,
      }),
      statuses: [{ event_id: id, step_id: "step-deposit", done_at: "2026-10-02T12:00:00Z", done_by: null, source: "auto", note: null }],
      todayYmd: TODAY_YMD,
    });
    const present = presentSteps(steps, eventDate, "Booked", "Wedding workflow · venue balance open");
    return {
      key: "villa",
      id,
      number: "500901",
      name: "Maya & Luis at Villa Toscana",
      status: { name: "Booked - Villa", color: "#16a34a", text_color: "#ffffff" },
      eventDate,
      setupTime: "15:30",
      startTime: "18:00",
      endTime: "23:00",
      guestCount: 140,
      venueName: "Villa Toscana Miami",
      venueCity: "Miami",
      venueState: "FL",
      venueAddress: "123 Demo Grove Ave",
      packageName: "Toscana Xpress Package",
      eventType: "Wedding",
      client,
      salesperson: "Alex Rivera",
      source: "Venue partner",
      addons: ["LED Dance Floor"],
      venueBilled: true,
      payerModelOn: true,
      clientBalance: 0,
      venueBalance: 2450,
      totals: {
        total,
        collected: paid,
        balance,
        clientBalance: 0,
        venueBalance: 2450,
        venueLabel: "Villa Toscana Miami",
        payerModelOn: true,
      },
      pkg: {
        id: "pkg-toscana",
        name: "Toscana Xpress Package",
        versionNo: 2,
        hours: 5,
        overtimeHourly: 250,
        price: 2450,
        payer: "venue",
        fillsBoxes: ["DJ / MC"],
      },
      boxes: [
        djBox(
          [
            { key: "pkg", kind: "included", label: "Toscana Xpress Package", quantity: 1, amount: 2450, payer: "venue", neededRole: "DJ", roleAssigned: true },
            { key: "addon", kind: "addon", label: "LED Dance Floor", quantity: 1, amount: 2100, payer: "client", neededRole: null, roleAssigned: null },
          ],
          [{ id: "crew1", name: "Jordan Blake", role: "Lead DJ", status: "Confirmed" }],
        ),
      ],
      payments: [
        {
          id: "pay-addon",
          paidAt: "2026-11-02T15:00:00Z",
          method: "Zelle",
          amount: 2100,
          status: "received",
          reason: "Add-on",
          payer: "client",
          notes: "LED Dance Floor — client paid",
        },
        {
          id: "pay-venue-check",
          paidAt: "2026-12-01T18:00:00Z",
          method: "Check",
          amount: 0,
          status: "received",
          reason: "Venue check",
          payer: "venue",
          notes: "Venue check recorded (package billed by venue)",
        },
      ],
      profit: {
        rows: [{ categoryId: "cat-dj", name: "DJ / MC", revenue: 4550, cost: 900, profit: 3650 }],
        totalRevenue: 4550,
        totalCost: 900,
        totalProfit: 3650,
        marginPct: 80.2,
        feePerGuest: 32.5,
      },
      moneySummary: { hidden: false, paid, total, balance },
      crew: [
        { id: "s1", role: "Lead DJ", name: "Jordan Blake", notified_at: "2026-10-01", confirmed_at: "2026-10-08" },
        { id: "s2", role: "Assistant", name: "Sam Ortiz", notified_at: "2026-10-01", confirmed_at: null },
      ],
      timeline: [
        { label: "Initial contact", date: "2026-08-10" },
        { label: "Quote sent", date: "2026-08-20" },
        { label: "Contract sent", date: "2026-08-25" },
        { label: "Contract signed", date: "2026-09-01" },
        { label: "Date booked", date: "2026-09-01" },
      ],
      notes: [{ id: "n1", body: "Venue bills package; client pays LED floor separately.", created_at: "2026-09-02T14:00:00Z", author_name: "Alex Rivera" }],
      recentActivity: [
        { id: "a1", created_at: "2026-12-01T18:05:00Z", actor: "Alex Rivera", action: "recorded venue check" },
        { id: "a2", created_at: "2026-11-02T15:10:00Z", actor: "System", action: "payment received $2,100.00" },
      ],
      payLinkClosed: false,
      payUrl: "http://localhost:3000/pay/demo-villa-token",
      canRecordVenueCheck: true,
      stages: stagesBooked,
      currentStageId: "st-booked",
      steps: present.steps,
      headline: present.headline,
      subhead: present.subhead,
      primaryHelper: { id: "h-crew", button_text: "Send event details to crew", title: "Employee Event Details" },
      badges: { money: 1, crew: 1, planning: 2 },
    } satisfies PreviewEvent;
  })(),

  wedding: (() => {
    const id = "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const eventDate = "2027-06-20";
    const client = {
      id: "c-ava",
      first: "Ava",
      last: "Nguyen",
      phone: "+17865550188",
      email: "ava.nguyen.demo@example.com",
      org: undefined as string | undefined,
    };
    const total = 3200;
    const paid = 800;
    const balance = 2400;
    const steps = evaluateSteps({
      steps: moneySteps("st-booked"),
      event: facts({
        id,
        event_date: eventDate,
        balance_due: balance,
        deposit_value: 800,
        payments_approved_total: paid,
        client: { first_name: client.first, last_name: client.last, email: client.email, cell_phone: client.phone },
        payer_model_on: false,
        client_balance: balance,
        venue_balance: 0,
        staff_all_confirmed: false,
      }),
      statuses: [{ event_id: id, step_id: "step-deposit", done_at: "2026-10-15T12:00:00Z", done_by: null, source: "auto", note: null }],
      todayYmd: TODAY_YMD,
    });
    const present = presentSteps(steps, eventDate, "Booked", "Wedding workflow · deposit in, balance due");
    return {
      key: "wedding",
      id,
      number: "500902",
      name: "Ava & Noah's Wedding",
      status: { name: "Booked EV", color: "#16a34a", text_color: "#ffffff" },
      eventDate,
      setupTime: "16:00",
      startTime: "18:30",
      endTime: "23:30",
      guestCount: 110,
      venueName: "Palm Court Gardens",
      venueCity: "Fort Lauderdale",
      venueState: "FL",
      venueAddress: "88 Palm Court Blvd",
      packageName: "The Xperience Package",
      eventType: "Wedding",
      client,
      salesperson: "Camila Santos",
      source: "Instagram",
      addons: ["Cold Sparks"],
      venueBilled: false,
      payerModelOn: false,
      clientBalance: balance,
      venueBalance: 0,
      totals: {
        total,
        collected: paid,
        balance,
        clientBalance: balance,
        venueBalance: 0,
        venueLabel: "Palm Court Gardens",
        payerModelOn: false,
      },
      pkg: {
        id: "pkg-xp",
        name: "The Xperience Package",
        versionNo: 1,
        hours: 5,
        overtimeHourly: 250,
        price: 2450,
        payer: "client",
        fillsBoxes: ["DJ / MC"],
      },
      boxes: [
        djBox(
          [
            { key: "pkg", kind: "included", label: "The Xperience Package", quantity: 1, amount: 2450, payer: "client", neededRole: "DJ", roleAssigned: true },
            { key: "addon", kind: "addon", label: "Cold Sparks", quantity: 1, amount: 750, payer: "client", neededRole: null, roleAssigned: null },
          ],
          [{ id: "crew1", name: "Riley Quinn", role: "Lead DJ", status: "Confirmed" }],
        ),
      ],
      payments: [
        {
          id: "pay-dep",
          paidAt: "2026-10-15T16:00:00Z",
          method: "Card",
          amount: 800,
          status: "received",
          reason: "Deposit",
          payer: "client",
          notes: "Retainer paid at booking",
        },
      ],
      profit: {
        rows: [{ categoryId: "cat-dj", name: "DJ / MC", revenue: 3200, cost: 700, profit: 2500 }],
        totalRevenue: 3200,
        totalCost: 700,
        totalProfit: 2500,
        marginPct: 78.1,
        feePerGuest: 29.09,
      },
      moneySummary: { hidden: false, paid, total, balance },
      crew: [
        { id: "s1", role: "Lead DJ", name: "Riley Quinn", notified_at: "2026-11-01", confirmed_at: "2026-11-04" },
        { id: "s2", role: "MC", name: "Taylor Brooks", notified_at: null, confirmed_at: null },
      ],
      timeline: [
        { label: "Initial contact", date: "2026-09-12" },
        { label: "Quote sent", date: "2026-09-18" },
        { label: "Contract sent", date: "2026-10-01" },
        { label: "Contract signed", date: "2026-10-14" },
        { label: "Date booked", date: "2026-10-15" },
      ],
      notes: [{ id: "n1", body: "Couple wants upbeat first dance remix.", created_at: "2026-10-16T14:00:00Z", author_name: "Camila Santos" }],
      recentActivity: [
        { id: "a1", created_at: "2026-10-15T16:05:00Z", actor: "System", action: "payment received $800.00" },
        { id: "a2", created_at: "2026-10-14T19:00:00Z", actor: "Ava Nguyen", action: "signed Booking Agreement" },
      ],
      payLinkClosed: false,
      payUrl: "http://localhost:3000/pay/demo-wedding-token",
      canRecordVenueCheck: false,
      stages: stagesBooked,
      currentStageId: "st-booked",
      steps: present.steps,
      headline: present.headline,
      subhead: present.subhead,
      primaryHelper: { id: "h-pay", button_text: "Send payment request", title: "Payment Request" },
      badges: { money: 2, crew: 1, planning: 3 },
    } satisfies PreviewEvent;
  })(),

  past: (() => {
    const id = "33333333-cccc-4ccc-8ccc-cccccccccccc";
    const eventDate = "2026-11-08";
    const client = {
      id: "c-elena",
      first: "Elena",
      last: "Vargas",
      phone: "+19545550133",
      email: "elena.vargas.demo@example.com",
    };
    const total = 2800;
    const paid = 500;
    const balance = 2300;
    const steps = evaluateSteps({
      steps: moneySteps("st-booked"),
      event: facts({
        id,
        event_date: eventDate,
        balance_due: balance,
        deposit_value: 500,
        payments_approved_total: paid,
        client: { first_name: client.first, last_name: client.last, email: client.email, cell_phone: client.phone },
        payer_model_on: false,
        client_balance: balance,
        venue_balance: 0,
        staff_all_confirmed: true,
      }),
      statuses: [],
      todayYmd: TODAY_YMD,
    });
    const present = presentSteps(steps, eventDate, "Booked", "Past event · money still owed");
    return {
      key: "past",
      id,
      number: "500780",
      name: "Elena & Marcus Reception",
      status: { name: "Booked EV", color: "#16a34a", text_color: "#ffffff" },
      eventDate,
      setupTime: "17:00",
      startTime: "19:00",
      endTime: "23:00",
      guestCount: 90,
      venueName: "Harbor Lights Ballroom",
      venueCity: "Hollywood",
      venueState: "FL",
      venueAddress: "400 Harbor Way",
      packageName: "The Xperience Package",
      eventType: "Wedding",
      client,
      salesperson: "Alex Rivera",
      source: "Referral",
      addons: [],
      venueBilled: false,
      payerModelOn: false,
      clientBalance: balance,
      venueBalance: 0,
      totals: {
        total,
        collected: paid,
        balance,
        clientBalance: balance,
        venueBalance: 0,
        venueLabel: "Harbor Lights Ballroom",
        payerModelOn: false,
      },
      pkg: {
        id: "pkg-xp",
        name: "The Xperience Package",
        versionNo: 1,
        hours: 4,
        overtimeHourly: 250,
        price: 2450,
        payer: "client",
        fillsBoxes: ["DJ / MC"],
      },
      boxes: [
        djBox(
          [{ key: "pkg", kind: "included", label: "The Xperience Package", quantity: 1, amount: 2450, payer: "client", neededRole: "DJ", roleAssigned: true }],
          [{ id: "crew1", name: "Jordan Blake", role: "Lead DJ", status: "Confirmed" }],
        ),
      ],
      payments: [
        {
          id: "pay-partial",
          paidAt: "2026-09-20T16:00:00Z",
          method: "Zelle",
          amount: 500,
          status: "received",
          reason: "Deposit",
          payer: "client",
          notes: "Partial retainer — balance still open after event",
        },
      ],
      profit: {
        rows: [{ categoryId: "cat-dj", name: "DJ / MC", revenue: 2800, cost: 650, profit: 2150 }],
        totalRevenue: 2800,
        totalCost: 650,
        totalProfit: 2150,
        marginPct: 76.8,
        feePerGuest: 31.11,
      },
      moneySummary: { hidden: false, paid, total, balance },
      crew: [{ id: "s1", role: "Lead DJ", name: "Jordan Blake", notified_at: "2026-10-01", confirmed_at: "2026-10-02" }],
      timeline: [
        { label: "Initial contact", date: "2026-07-01" },
        { label: "Quote sent", date: "2026-07-10" },
        { label: "Contract sent", date: "2026-07-20" },
        { label: "Contract signed", date: "2026-08-01" },
        { label: "Date booked", date: "2026-08-02" },
      ],
      notes: [{ id: "n1", body: "Event date passed — collect remaining balance offline.", created_at: "2026-11-09T10:00:00Z", author_name: "Alex Rivera" }],
      recentActivity: [
        { id: "a1", created_at: "2026-11-09T10:05:00Z", actor: "Alex Rivera", action: "marked follow-up for balance due" },
        { id: "a2", created_at: "2026-11-08T23:30:00Z", actor: "Jordan Blake", action: "checked out" },
      ],
      payLinkClosed: true,
      payUrl: "http://localhost:3000/pay/demo-past-token",
      canRecordVenueCheck: false,
      stages: stagesBooked,
      currentStageId: "st-booked",
      steps: present.steps,
      headline: present.headline,
      subhead: present.subhead,
      primaryHelper: null,
      badges: { money: 2, planning: 1 },
    } satisfies PreviewEvent;
  })(),
};

export function isPreviewEventKey(v: string | null | undefined): v is PreviewEventKey {
  return v === "villa" || v === "wedding" || v === "past";
}
