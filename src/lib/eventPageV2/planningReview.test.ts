import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const page = readFileSync(join(root, "src/app/(app)/events/[id]/page.tsx"), "utf8");
const checks = readFileSync(join(root, "src/lib/workflows/checks.ts"), "utf8");
const ai = readFileSync(join(root, "src/lib/eventAI.ts"), "utf8");

describe("event page v2 Planning tab (Phase 8)", () => {
  it("wires EventPlanningTab only behind event_page_v2", () => {
    assert.match(page, /EventPlanningTab/);
    // Classic UrlTabs block still mounts notesTab, not EventPlanningTab.
    assert.match(page, /id: "notes", label: "Planning \/ Notes".*content: notesTab/s);
    assert.equal((page.match(/<EventPlanningTab/g) ?? []).length, 1);
  });

  it("feeds readiness open items into the Planning badge", () => {
    assert.match(page, /readinessOpen > 0/);
    assert.match(page, /v2Counts\.planning = \(v2Counts\.planning \?\? 0\) \+ readinessOpen/);
  });

  it("plugs run_of_show_ready into workflow auto-checks", () => {
    assert.match(checks, /run_of_show_ready\(event\)/);
    assert.match(page, /runOfShowReady:\s*readinessIsClean\(readinessItems\)/);
  });

  it("does not bring back the AI Assistant card", () => {
    assert.match(ai, /AI Assistant card was\s+removed/);
    assert.doesNotMatch(page, /AI Assistant|EventAI|ask the assistant/i);
  });

  it("keeps classic Planning / Notes content when the flag is off", () => {
    assert.match(page, /id: "notes", label: "Planning \/ Notes".*content: notesTab/s);
  });

  it("uses the shared staff display-name helper on the event page", () => {
    assert.match(page, /staffDisplayName/);
    assert.match(page, /staffOfficeName/);
  });
});
