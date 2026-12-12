import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { EVENT_DATASET_TAB, loadsOnTab } from "./eventTabData.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const page = readFileSync(join(root, "src/app/(app)/events/[id]/page.tsx"), "utf8");

describe("event tab datasets", () => {
  it("loads planner templates and Spotify on Details, not Notes", () => {
    assert.equal(EVENT_DATASET_TAB.planningTemplates, "details");
    assert.equal(EVENT_DATASET_TAB.spotify, "details");
    assert.equal(EVENT_DATASET_TAB.plannerTimeline, "details");
    assert.equal(loadsOnTab("details", "planningTemplates"), true);
    assert.equal(loadsOnTab("notes", "planningTemplates"), false);
    assert.equal(loadsOnTab("notes", "spotify"), false);
  });

  it("loads the add-on catalog, packages, and trips on Financials", () => {
    assert.equal(EVENT_DATASET_TAB.addonCatalog, "financials");
    assert.equal(EVENT_DATASET_TAB.packages, "financials");
    assert.equal(EVENT_DATASET_TAB.trips, "financials");
    assert.equal(EVENT_DATASET_TAB.vehicles, "financials");
    assert.equal(loadsOnTab("financials", "addonCatalog"), true);
    assert.equal(loadsOnTab("booking", "addonCatalog"), false);
    assert.equal(loadsOnTab("logistics", "trips"), false);
  });

  it("loads the event log on Booking", () => {
    assert.equal(EVENT_DATASET_TAB.eventLog, "booking");
    assert.equal(loadsOnTab("booking", "eventLog"), true);
    assert.equal(loadsOnTab("details", "eventLog"), false);
  });

  it("loads datasets on remapped v2 tabs when eventPageV2 is on", () => {
    assert.equal(loadsOnTab("overview", "eventLog", { eventPageV2: true }), true);
    assert.equal(loadsOnTab("activity", "eventLog", { eventPageV2: true }), true);
    assert.equal(loadsOnTab("booking", "eventLog", { eventPageV2: true }), false);
    assert.equal(loadsOnTab("money", "addonCatalog", { eventPageV2: true }), true);
    assert.equal(loadsOnTab("financials", "addonCatalog", { eventPageV2: true }), false);
    assert.equal(loadsOnTab("planning", "planningTemplates", { eventPageV2: true }), true);
    assert.equal(loadsOnTab("details", "planningTemplates", { eventPageV2: true }), false);
  });

  it("gates the event-page queries with those datasets", () => {
    // Phase 1: page wraps loadsOnTab in tabLoads(...) so classic + v2 share one call site.
    assert.match(page, /tabLoads\("planningTemplates"\)[\s\S]{0,180}from\("planning_templates"\)/);
    assert.match(page, /tabLoads\("spotify"\)/);
    assert.match(page, /tabLoads\("plannerTimeline"\)[\s\S]{0,280}from\("planning_sections"\)/);
    assert.match(page, /tabLoads\("addonCatalog"\)[\s\S]{0,180}from\("addons"\)/);
    assert.match(page, /tabLoads\("packages"\)[\s\S]{0,180}from\("packages"\)/);
    assert.match(page, /tabLoads\("trips"\)[\s\S]{0,220}from\("event_trips"\)/);
    assert.match(page, /tabLoads\("vehicles"\)[\s\S]{0,160}from\("vehicles"\)/);
    assert.match(page, /tabLoads\("eventLog"\)[\s\S]{0,180}from\("event_logs"\)/);
    assert.match(page, /loadsOnTab\(activeTab, dataset, \{ eventPageV2 \}\)/);
    assert.doesNotMatch(page, /want\("notes"\)[\s\S]{0,80}from\("planning_templates"\)/);
    assert.doesNotMatch(page, /want\("booking"\)[\s\S]{0,80}from\("addons"\)/);
    assert.doesNotMatch(page, /want\("booking"\)[\s\S]{0,120}from\("packages"\)/);
  });
});
