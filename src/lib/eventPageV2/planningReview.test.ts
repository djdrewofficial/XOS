import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const page = read("src/app/(app)/events/[id]/page.tsx");
const checks = read("src/lib/workflows/checks.ts");
const ai = read("src/lib/eventAI.ts");
const tab = read("src/components/event-v2/EventPlanningTab.tsx");
const card = read("src/components/event-v2/PlanningAppAccessCard.tsx");
const appAccessActions = read("src/app/(app)/events/appAccessActions.ts");
const demoActions = read("src/app/(app)/events/demoModeActions.ts");
const eventActions = read("src/app/(app)/events/actions.ts");

/** Body of the classic notesTab JSX (flag off "Planning / Notes"). */
function classicNotesTab(): string {
  const start = page.indexOf("const notesTab = (");
  const end = page.indexOf("/* ---------- TAB: Documents", start);
  assert.ok(start > 0 && end > start);
  return page.slice(start, end);
}

describe("event page v2 Planning tab (Phase 8)", () => {
  it("wires EventPlanningTab only behind event_page_v2", () => {
    assert.match(page, /id: "notes", label: "Planning \/ Notes".*content: notesTab/s);
    assert.equal((page.match(/<EventPlanningTab/g) ?? []).length, 1);
    const v2Start = page.indexOf("if (eventPageV2) {");
    assert.ok(page.indexOf("<EventPlanningTab") > v2Start);
  });

  it("feeds readiness open items into the Planning badge without double counting the workflow step", () => {
    assert.match(page, /readinessOpen > 0/);
    assert.match(page, /v2Counts\.planning = \(v2Counts\.planning \?\? 0\) \+ readinessOpen/);
    assert.match(page, /auto_check !== "run_of_show_ready"/);
  });

  it("plugs run_of_show_ready into workflow auto-checks from the same checklist", () => {
    assert.match(checks, /run_of_show_ready\(event\)/);
    assert.match(page, /runOfShowReady:\s*readinessIsClean\(readinessItems\)/);
  });

  it("loads readiness data on every v2 tab (badge) in the shared batch, not only on Planning", () => {
    assert.match(page, /const needsReadiness = eventPageV2 \|\| !!workflowSettings\?\.workflows_enabled/);
    assert.match(page, /needsReadiness && !want\("notes"\)\s*\?\s*supabase\s*\.from\("planning_sections"\)/);
    assert.match(page, /deleted_by_host_at, sort_order"\)/);
  });

  it("does not bring back the AI Assistant card", () => {
    assert.match(ai, /AI Assistant card was\s+removed/);
    assert.doesNotMatch(page, /AI Assistant|EventAI|ask the assistant/i);
  });
});

describe("flag-off parity", () => {
  it("classic plannerMode ignores the v2 planning_source override", () => {
    assert.match(page, /const plannerMode: "xos" \| "vibo" \| "none" = planningSeeded \? "xos" : viboLink \? "vibo" : "none";/);
  });

  it("classic On-Site Snapshot keeps the single display name (no legal-name suffix)", () => {
    const notes = classicNotesTab();
    assert.match(notes, /<li key=\{i\}>\{s\.name\} <span className="text-zinc-400">· \{s\.role\}<\/span><\/li>/);
    assert.doesNotMatch(notes, /secondary/);
  });

  it("legal-name secondary only renders inside the v2 Planning tab", () => {
    assert.doesNotMatch(page, /staffOfficeName/);
    assert.match(tab, /staffOfficeName/);
  });

  it("v2-only lookups (last active, planning call link) are skipped when the flag is off", () => {
    assert.match(page, /const v2PlanningOpen = eventPageV2 && activeTab === "planning";/);
    assert.match(page, /v2PlanningOpen && clientIdsWithLogin\.size > 0/);
  });
});

describe("Planning tab restores classic features", () => {
  it("app access card keeps remove, resend, revoke, email code and demo controls", () => {
    for (const fn of [
      "removeAppMember",
      "resendAppInvite",
      "revokeAppInvite",
      "emailAppJoinCode",
      "resetAppJoinLink",
      "copyAppJoinLink",
      "sendAppDemoAction",
      "enableEventDemoModeAction",
      "disableEventDemoModeAction",
    ]) {
      assert.match(card, new RegExp(`${fn}\\(`), fn);
    }
    assert.match(card, /HAS_REAL_DATA/);
    assert.match(card, /"clean_slate"/);
    assert.match(card, /"keep_client"/);
    assert.match(card, /One-time setup needed/);
  });

  it("guards every card action against double clicks", () => {
    assert.match(card, /if \(busy\.current\) return;/);
  });

  it("Planning tab still has do-not-play, package/add-ons, guest reports, Fireflies and notes", () => {
    assert.match(page, /doNotPlay=\{\s*resolvedSource === "xos" \|\| doNotPlaySongs\.length > 0 \|\| doNotPlayText/);
    assert.doesNotMatch(page, /RunOfShowButton|runOfShow=/);
    assert.doesNotMatch(tab, /Run of show readiness|Generate Run of Show/);
    assert.match(page, /snapshot=\{\{ packageName: pkgName, addons: hubAddons \}\}/);
    assert.match(page, /guestReports=\{want\("notes"\) \? <EventModerationPanel/);
    assert.match(page, /<EventFireflies eventId=\{id\} meetings=\{ffMeetings\}/);
    assert.match(page, /internalNotes=\{internalNotesCard\}/);
    assert.match(page, /Upload a timeline PDF/);
  });
});

describe("Planning tab security", () => {
  it("app access server actions are office-only, not just events=edit", () => {
    assert.match(appAccessActions, /requireOffice\(await getMe\(supabase\)\)/);
  });

  it("demo mode and source switch actions check events=edit and office", () => {
    for (const name of ["enableEventDemoModeAction", "disableEventDemoModeAction", "sendAppDemoAction"]) {
      const body = demoActions.slice(demoActions.indexOf(`function ${name}`));
      assert.match(body.slice(0, 400), /requireModule\("events", "edit"[\s\S]*officeOnly\(\)/, name);
    }
    const src = eventActions.slice(eventActions.indexOf("function setEventPlanningSource"));
    assert.match(src.slice(0, 300), /requireModule\("events", "edit"[\s\S]*officeOnly\(\)/);
  });

  it("send app demo never returns the full host join URL to the browser", () => {
    assert.match(demoActions, /host_join_url: _omit/);
    assert.match(demoActions, /DistributiveOmit<SendAppDemoResult, "host_join_url">/);
  });
});
