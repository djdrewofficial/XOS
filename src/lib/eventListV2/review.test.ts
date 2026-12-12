import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("events list v2 wiring", () => {
  it("gates the new list on event_page_v2 and keeps classic for field staff", () => {
    const page = read("src/app/(app)/events/page.tsx");
    assert.match(page, /readEventPageV2Flag/);
    assert.match(page, /loadEventListV2/);
    assert.match(page, /EventsListV2/);
    assert.match(page, /!me\.fieldStaff/);
    assert.match(page, /ClassicEventsList|EventsGrid/);
  });

  it("renames the settings flag to Event redesign (v2)", () => {
    const editor = read("src/app/(app)/settings/workflows/WorkflowsEditor.tsx");
    assert.match(editor, /Event redesign \(v2\)/);
    assert.match(editor, /new Events list/);
  });

  it("isolates money column for Phase 5 replacement", () => {
    const money = read("src/lib/eventListV2/money.ts");
    assert.match(money, /listMoneyColumn/);
    assert.match(money, /Phase 5/);
    assert.match(money, /eventFinancialsHidden/);
  });

  it("uses displayPhone and batched attention helpers", () => {
    const load = read("src/lib/eventListV2/load.ts");
    assert.match(load, /displayPhone/);
    assert.match(load, /attentionChipsForEvents/);
    assert.match(load, /\.in\("event_id"/);
    const attention = read("src/lib/eventListV2/attention.ts");
    assert.match(attention, /AUTO_CHECKS/);
    assert.match(attention, /isStepOverdue/);
  });
});
