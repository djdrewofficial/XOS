import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadsOnTab } from "../eventTabData.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const page = read("src/app/(app)/events/[id]/page.tsx");
const nextStep = read("src/components/workflows/NextStepCard.tsx");
const settingsPage = read("src/app/(app)/settings/workflows/page.tsx");
const actions = read("src/app/(app)/events/actions.ts");

describe("event page v2: classic layout keeps its links", () => {
  it("NextStepCard defaults to classic tab keys, which the classic page understands", () => {
    assert.match(nextStep, /tabMode = "classic"/);
    assert.match(nextStep, /v2 \? "\?tab=money" : "\?tab=financials"/);
    assert.match(nextStep, /v2 \? "\?tab=planning" : "\?tab=notes"/);
    assert.match(nextStep, /href=\{`#helper-\$\{helperId\}`\}/);
  });

  it("only the v2 Overview opts NextStepCard into v2 tab keys", () => {
    const overview = read("src/components/event-v2/EventOverviewTab.tsx");
    assert.match(overview, /tabMode="v2"/);
    assert.doesNotMatch(page, /tabMode="v2"/);
  });
});

describe("event page v2: Overview stays light", () => {
  it("does not load the Planning datasets on Overview", () => {
    assert.match(page, /notes: \["planning"\],/);
    assert.equal(loadsOnTab("overview", "planningTemplates", { eventPageV2: true }), false);
    assert.equal(loadsOnTab("overview", "spotify", { eventPageV2: true }), false);
  });

  it("loads join links and app invites only where App Access renders", () => {
    assert.match(page, /wantAppAccess = eventPageV2 \? activeTab === "planning" : want\("client"\)/);
    assert.match(page, /wantAppAccess \? loadJoinLinks\(id\) :/);
  });
});

describe("event page v2: phone footer", () => {
  it("has no backdrop-filter, so fixed confirm dialogs are not trapped in the bar", () => {
    const start = page.indexOf("Phone sticky footer");
    // Spacer grew for safe-area + taller Actions; keep matching either marker.
    const endMarkers = [
      'className="h-[calc(6rem+env(safe-area-inset-bottom))] md:hidden"',
      'className="h-20 md:hidden"',
    ];
    const end = endMarkers.map((m) => page.indexOf(m, start)).find((i) => i > start) ?? -1;
    assert.ok(start >= 0 && end > start, "v2 phone footer block not found");
    const footer = page.slice(start, end);
    assert.doesNotMatch(footer, /backdrop-blur/);
    assert.match(footer, /menuPlacement="up"/);
  });
});

describe("event page v2 phase 3: Actions menu + send confirm", () => {
  const bar = read("src/components/BookingHelperBar.tsx");
  const dialog = read("src/components/event-v2/HelperSendConfirmDialog.tsx");

  it("portals the Actions menu and send dialog above the phone footer", () => {
    assert.match(bar, /createPortal/);
    assert.match(bar, /xos-actions-menu-portal/);
    assert.match(dialog, /createPortal/);
    assert.match(dialog, /z-\[80\]/);
  });

  it("uses the phase-3 grouped helpers module and side-effect summary", () => {
    assert.match(bar, /groupHelpers/);
    assert.match(bar, /helperDisabledReason/);
    assert.match(bar, /sideEffectSummary/);
    assert.match(bar, /isStatusOnlyHelper/);
    assert.match(dialog, /sideEffectText/);
  });

  it("wires v2 BookingHelperBar with statuses, financialsHidden, and Pause", () => {
    assert.match(page, /statuses=\{statusOptions\}/);
    assert.match(page, /financialsHidden=\{financialsHidden\}/);
    assert.match(page, /onToggleComms=/);
    assert.match(page, /commsPaused=\{commsPaused\}/);
  });

  it("passes Pause as a bound server action (a plain closure can't cross to a client component)", () => {
    assert.doesNotMatch(page, /onToggleComms=\{async/);
    assert.equal((page.match(/onToggleComms=\{setEventCommsPaused\.bind\(null, id, !commsPaused\)\}/g) ?? []).length, 2);
  });

  it("has one send pipeline: every helper run goes through the run guard and runBookingHelper", () => {
    const calls = bar.match(/await runBookingHelper\(/g) ?? [];
    assert.equal(calls.length, 2);
    assert.equal((bar.match(/guardRef\.current\.run\(/g) ?? []).length, 4);
    assert.doesNotMatch(bar, /executeBookingHelper|run_booking_helper/);
    // header shows only the phase-3 dialog, the classic bar only its own
    assert.match(bar, /const classicDialog = confirm && variant === "bar"/);
    assert.match(bar, /confirm && variant === "header" \? \(\s*<HelperSendConfirmDialog/);
  });

  it("never opens a greyed helper, whatever button reached it", () => {
    assert.match(bar, /if \(variant === "header" && helperDisabledReason\(h, visCtx\)\) return;/);
    const listener = bar.slice(bar.indexOf("function onRun"), bar.indexOf("RUN_HELPER_EVENT, onRun"));
    assert.match(listener, /visible\.find/);
  });

  it("Undo restores without running status automations and is server-checked", () => {
    const undo = bar.slice(bar.indexOf("function undoStatus"), bar.indexOf("async function copyProposal"));
    assert.match(undo, /undoEventStatusChange\(/);
    assert.doesNotMatch(undo, /setEventStatus\(/);
    const action = actions.slice(
      actions.indexOf("export async function undoEventStatusChange"),
      actions.indexOf("export async function setEventCommsPaused"),
    );
    assert.ok(action.length > 0);
    assert.doesNotMatch(action, /runAutomations/);
    assert.match(action, /officeOnly\(\)/);
    for (const table of ["email_log", "sms_log", "app_notification_log", "booking_helper_runs", "expenses"]) {
      assert.match(action, new RegExp(`from\\("${table}"\\)`));
    }
    assert.match(action, /\.eq\("status_id", input\.toStatusId\)/);
  });

  it("asks before a direct status pick that runs automations", () => {
    assert.match(bar, /statusAutomations\[s\.id\] \?\? \[\]\)\.length > 0\) \{\s*setStatusConfirm\(s\)/);
    assert.match(page, /statusAutomations=\{statusAutomations\}/);
  });

  it("checks helper role rules before returning rendered previews", () => {
    for (const fn of ["getHelperStaffRecipientPreview", "getHelperEmailPreview"]) {
      const body = actions.slice(actions.indexOf(`export async function ${fn}`));
      assert.match(body.slice(0, body.indexOf("\n}\n")), /requireHelperRunnable\(helperId\)/);
    }
  });

  it("leaves the classic Booking Helpers bar path intact", () => {
    assert.match(bar, /variant === "bar"/);
    assert.match(bar, /Booking Helpers/);
    assert.match(page, /<BookingHelperBar[\s\S]*?helpers=\{helpersWithSummary\}/);
  });
});

describe("event page v2: nothing dropped from Details", () => {
  it("shows the Venue card on Crew & Gear", () => {
    assert.match(page, /\{staffTab\}\s*<div className="grid gap-5 lg:grid-cols-2">\{venueCard\}<\/div>/);
  });

  it("masks join links only on v2", () => {
    assert.match(page, /maskLinks=\{eventPageV2\}/);
  });
});

describe("event page v2: Edit details drawer", () => {
  it("clears the room only when the drawer changes the venue", () => {
    assert.match(actions, /if \(\(current\?\.venue_id \?\? null\) !== venueId\) \{\s*patch\.venue_id = venueId;[\s\S]{0,120}patch\.venue_room_id = null;/);
  });
});

describe("Workflows settings before migration 00259", () => {
  it("falls back to workflows_enabled alone when event_page_v2 is missing", () => {
    assert.match(settingsPage, /isEventPageV2ColumnMissing\(full\.error\)/);
    assert.match(settingsPage, /select\("workflows_enabled"\)/);
  });
});
