import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EVENT_V2_TAB_ORDER,
  isLegacyEventTab,
  LEGACY_TAB_TO_V2,
  resolveEventV2Tab,
} from "./tabs.ts";

describe("event page v2 tab mapping", () => {
  it("defaults empty and unknown tabs to overview", () => {
    assert.equal(resolveEventV2Tab(undefined), "overview");
    assert.equal(resolveEventV2Tab(""), "overview");
    assert.equal(resolveEventV2Tab("nope"), "overview");
  });

  it("accepts new v2 tab keys", () => {
    for (const id of EVENT_V2_TAB_ORDER) {
      assert.equal(resolveEventV2Tab(id), id);
    }
    assert.equal(resolveEventV2Tab("photobooth"), "photobooth");
  });

  it("maps every classic tab key to a v2 tab", () => {
    assert.equal(LEGACY_TAB_TO_V2.notes, "planning");
    assert.equal(LEGACY_TAB_TO_V2.comms, "messages");
    assert.equal(LEGACY_TAB_TO_V2.details, "overview");
    assert.equal(LEGACY_TAB_TO_V2.booking, "activity");
    assert.equal(LEGACY_TAB_TO_V2.financials, "money");
    assert.equal(LEGACY_TAB_TO_V2.staff, "crew");
    assert.equal(LEGACY_TAB_TO_V2.vendors, "crew");
    assert.equal(LEGACY_TAB_TO_V2.logistics, "crew");
    assert.equal(LEGACY_TAB_TO_V2.documents, "files");
    assert.equal(LEGACY_TAB_TO_V2.client, "client");
    assert.equal(LEGACY_TAB_TO_V2.photobooth, "photobooth");
  });

  it("redirects old deep-link keys to the new tabs", () => {
    assert.equal(resolveEventV2Tab("notes"), "planning");
    assert.equal(resolveEventV2Tab("comms"), "messages");
    assert.equal(resolveEventV2Tab("financials"), "money");
    assert.equal(resolveEventV2Tab("staff"), "crew");
    assert.equal(resolveEventV2Tab("vendors"), "crew");
    assert.equal(resolveEventV2Tab("logistics"), "crew");
    assert.equal(resolveEventV2Tab("documents"), "files");
    assert.equal(resolveEventV2Tab("details"), "overview");
    assert.equal(resolveEventV2Tab("booking"), "activity");
  });

  it("flags classic keys as legacy redirects", () => {
    assert.equal(isLegacyEventTab("notes"), true);
    assert.equal(isLegacyEventTab("financials"), true);
    assert.equal(isLegacyEventTab("overview"), false);
    assert.equal(isLegacyEventTab("money"), false);
    assert.equal(isLegacyEventTab(null), false);
  });

  it("hides photobooth when the event has none", () => {
    assert.equal(resolveEventV2Tab("photobooth", { hasPhotobooth: false }), "overview");
    assert.equal(resolveEventV2Tab("photobooth", { hasPhotobooth: true }), "photobooth");
  });
});
