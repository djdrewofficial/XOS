import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { displayPhone } from "../phone.ts";
import { badgeCountsForOpenSteps, tabForOpenStep } from "./badges.ts";
import type { EvaluatedStep, WorkflowStepRow } from "../workflows/types.ts";
import { EVENT_V2_TAB_ORDER } from "./tabs.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

function step(partial: Partial<WorkflowStepRow> & { name: string }): WorkflowStepRow {
  return {
    id: partial.id ?? `step-${partial.name}`,
    stage_id: "stage-1",
    name: partial.name,
    position: partial.position ?? 0,
    timing_anchor: partial.timing_anchor ?? "event_date",
    timing_days: partial.timing_days ?? null,
    timing_prior_step_id: null,
    owner: partial.owner ?? "office",
    completion: partial.completion ?? "auto",
    auto_check: partial.auto_check ?? null,
    helper_id: partial.helper_id ?? null,
    builtin_action: partial.builtin_action ?? null,
    is_active: true,
  };
}

function evaluated(s: WorkflowStepRow, done = false): EvaluatedStep {
  return { step: s, done, source: done ? "auto" : null, statusText: "", overdue: false };
}

describe("phase 9: Client / Messages / Files / Activity wiring", () => {
  const page = read("src/app/(app)/events/[id]/page.tsx");
  const clientTab = read("src/components/event-v2/EventClientTab.tsx");
  const messages = read("src/components/event-v2/EventMessagesTab.tsx");
  const files = read("src/components/event-v2/EventFilesTab.tsx");
  const activity = read("src/components/event-v2/EventActivityTab.tsx");
  const fsPage = read("src/app/(app)/events/[id]/FieldStaffEventPage.tsx");

  it("v2 Client tab uses displayPhone and confirm composers (not auto-send)", () => {
    assert.match(clientTab, /displayPhone/);
    assert.match(clientTab, /ClientContactActions/);
    assert.match(page, /<EventClientTab/);
    assert.doesNotMatch(clientTab, /EventAppAccess|EventDemoMode|demoMode/);
    const actions = read("src/components/event-v2/ClientContactActions.tsx");
    assert.match(actions, /Confirm send/);
    assert.match(actions, /startConversation|sendInboxReply/);
  });

  it("v2 Messages reuses ScheduledComms + EventComms with confirms", () => {
    assert.match(page, /<EventMessagesTab/);
    assert.match(messages, /ConfirmingScheduledComms|confirm\(/);
    assert.match(messages, /confirmSends/);
    assert.match(messages, /Resume auto messages|Pause auto messages/);
  });

  it("v2 Files has proposal, signing status, docs, uploads, contract notes, Drive links; no new contract send", () => {
    assert.match(page, /<EventFilesTab/);
    assert.match(files, /Proposal link/);
    assert.match(files, /Signing and contract status/);
    assert.match(files, /Drive, timeline, and gallery/);
    assert.match(files, /Send Contract in the Actions menu/);
    assert.doesNotMatch(files, /sendContract|queueTemplateSend|runBookingHelper/);
  });

  it("Activity uses GET filters and server-side paging helpers", () => {
    assert.match(activity, /method="get"/);
    assert.match(activity, /name="who"/);
    assert.match(page, /activityRange|parseActivityFilter/);
    assert.match(page, /\.range\(from, to\)/);
  });

  it("phone pass: Call / Text / Directions under the title + sticky Actions bar", () => {
    assert.match(page, /PhoneQuickActions/);
    assert.match(page, /Phone sticky footer/);
    assert.match(read("src/components/event-v2/PhoneQuickActions.tsx"), /Directions/);
  });

  it("field staff v2 branches on the flag; classic page unchanged when flag off", () => {
    assert.match(fsPage, /FieldStaffEventPageV2/);
    assert.match(fsPage, /buildFieldStaffV2Payload/);
    assert.match(fsPage, /if \(eventPageV2\)/);
  });

  it("field staff flag + scan gate read company_settings with the service role (RLS hides it from field staff)", () => {
    assert.match(fsPage, /loadEventPageV2FlagForAnyStaff\(createAdminClient\(\)\)/);
    const gear = read("src/app/(app)/events/gearActions.ts");
    assert.match(gear, /loadEventPageV2FlagForAnyStaff\(createAdminClient\(\)\)/);
    const scan = gear.slice(gear.indexOf("export async function scanCaseAction"));
    assert.match(scan, /requireEventTouch\(/);
    assert.match(scan, /scanCaseMinLevel\(me\)/);
  });

  it("v2 Messages / Client composers keep the double-click-safe confirm gate", () => {
    assert.match(read("src/components/MessageParts.tsx"), /confirmStep\(/);
    assert.match(read("src/components/event-v2/ClientContactActions.tsx"), /CONFIRM_ARM_MS/);
  });
});

describe("phase 9: badge rules cover every v2 tab home", () => {
  it("maps at least one open step onto each non-overview tab", () => {
    const samples: WorkflowStepRow[] = [
      step({ name: "Contact", auto_check: "client_contact_on_file" }),
      step({ name: "Pay", builtin_action: "copy_pay_link" }),
      step({ name: "Crew", builtin_action: "open_tab:staff" }),
      step({ name: "Plan", auto_check: "planner_started" }),
      step({ name: "Msgs", builtin_action: "open_tab:comms" }),
      step({ name: "Docs", auto_check: "contract_signed" }),
      step({ name: "Log", builtin_action: "open_tab:booking" }),
      step({ name: "Booth", builtin_action: "open_tab:photobooth" }),
    ];
    const homes = new Set(samples.map((s) => tabForOpenStep(s)));
    for (const tab of EVENT_V2_TAB_ORDER) {
      if (tab === "overview") continue;
      assert.ok(homes.has(tab), `expected a badge home for ${tab}`);
    }
    assert.ok(homes.has("photobooth"));
    const counts = badgeCountsForOpenSteps(samples.map((s) => evaluated(s)));
    assert.equal(counts.overview, undefined);
    assert.ok((counts.client ?? 0) >= 1);
    assert.ok((counts.messages ?? 0) >= 1);
    assert.ok((counts.files ?? 0) >= 1);
    assert.ok((counts.activity ?? 0) >= 1);
  });
});

describe("phase 9: phone formatter reuse", () => {
  it("Client tab and field-staff v2 format phones the same way as Phase 0", () => {
    assert.equal(displayPhone("9734799068"), "(973) 479-9068");
    assert.match(read("src/components/event-v2/EventClientTab.tsx"), /displayPhone\(c\.cell_phone\)/);
    assert.match(read("src/components/event-v2/FieldStaffEventPageV2.tsx"), /displayPhone\(c\.cell_phone\)/);
  });
});
