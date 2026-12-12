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
    assert.match(page, /joinLinkState = wantAppAccess \?/);
  });
});

describe("event page v2: phone footer", () => {
  it("has no backdrop-filter, so fixed confirm dialogs are not trapped in the bar", () => {
    const footer = page.slice(page.indexOf("Phone sticky footer"), page.indexOf('<div className="h-20 md:hidden"'));
    assert.ok(footer.length > 0);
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
