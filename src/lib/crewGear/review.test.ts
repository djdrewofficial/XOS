/* Source-review: Crew & Gear v2 wiring and wage gating live in the loader. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const page = readFileSync(join(root, "src/app/(app)/events/[id]/page.tsx"), "utf8");
const migration = readFileSync(join(root, "supabase/migrations/00264_gear_by_case.sql"), "utf8");

describe("crew gear review", () => {
  it("event page loads EventCrewGearTab behind event_page_v2", () => {
    assert.match(page, /EventCrewGearTab/);
    assert.match(page, /gateStaffWagesForViewer/);
    assert.match(page, /canViewCrewWages/);
    assert.match(page, /crewGearTab/);
  });

  it("00264 is additive and seeds fixed gear type ids", () => {
    assert.doesNotMatch(migration, /\bdrop\s+(table|column)\b/i);
    assert.match(migration, /a1640001-0000-4000-8000-000000000001/);
    assert.match(migration, /sync_event_gear_requirements/);
    assert.match(migration, /gear_availability/);
    assert.match(migration, /gear_shortages/);
  });

  it("add-on / package writes resync in the DB (every write path), not per call site", () => {
    assert.match(migration, /create trigger event_addons_gear_sync/);
    assert.match(migration, /create trigger events_package_gear_sync\b/);
    const create = readFileSync(join(root, "src/lib/eventCreate.ts"), "utf8");
    assert.doesNotMatch(create, /syncEventGearRequirements/);
  });

  it("classic equipment selects / writes never name 00264 columns unless v2 or the form sent them", () => {
    assert.match(page, /eventPageV2\s*\?\s*EVENT_EQUIPMENT_SELECT_V2/);
    const eq = readFileSync(join(root, "src/app/(app)/equipment/actions.ts"), "utf8");
    assert.match(eq, /formData\.has\("gear_type_id"\)/);
  });

  it("crew pay is never zeroed or set by non-owners when v2 hides pay inputs", () => {
    const actions = readFileSync(join(root, "src/app/(app)/events/actions.ts"), "utf8");
    const update = actions.slice(actions.indexOf("export async function updateStaffDetails"));
    assert.match(update.slice(0, 1500), /formData\.has\("pay_type"\) && \(await canSetCrewPay\(supabase\)\)/);
    const assign = actions.slice(actions.indexOf("export async function assignStaff"));
    assert.match(assign.slice(0, 1500), /allowPay = await canSetCrewPay\(supabase\)/);
    const tab = readFileSync(join(root, "src/components/event-v2/EventCrewGearTab.tsx"), "utf8");
    assert.match(tab, /<AssignStaffForm[^>]*showPay=\{canViewWages\}[^>]*confirmSend/);
  });
});
