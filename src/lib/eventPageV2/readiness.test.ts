import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDayOfPreview,
  buildReadinessChecklist,
  readinessIsClean,
  readinessOpenCount,
} from "./readiness.ts";

describe("buildReadinessChecklist", () => {
  it("for Vibo checks link, timeline, guests, vendors", () => {
    const items = buildReadinessChecklist({
      source: "vibo",
      guest_count: null,
      vendor_count: 0,
      vibo_link: null,
      gdrive_timeline: null,
      sections: [],
      songs: [],
    });
    assert.ok(items.some((i) => i.id === "vibo_link" && !i.done));
    assert.ok(items.some((i) => i.id === "guest_count" && !i.done));
    assert.equal(readinessOpenCount(items) >= 3, true);
  });

  it("marks Vibo ready when link + timeline + guests + vendors exist", () => {
    const items = buildReadinessChecklist({
      source: "vibo",
      guest_count: 120,
      vendor_count: 2,
      vibo_link: "https://vibodj.app.link/x",
      gdrive_timeline: "https://docs.google.com/x",
      sections: [],
      songs: [],
    });
    assert.equal(readinessIsClean(items), true);
  });

  it("for XOS checks timeline times, entrance, first dance, special dances, ceremony", () => {
    const sections = [
      { id: "1", title: "First Dance", section_type: "timeline", time_label: "8:00 PM", client_notes: null },
      { id: "2", title: "Couple Entrance", section_type: "timeline", time_label: null, client_notes: null },
      { id: "3", title: "Processional", section_type: "timeline", time_label: "5:00 PM", client_notes: "Aisle walk" },
    ];
    const songs = [{ section_id: "1", title: "At Last", do_not_play: false }];
    const items = buildReadinessChecklist({
      source: "xos",
      guest_count: 100,
      vendor_count: 1,
      planning_seeded: true,
      sections,
      songs,
    });
    assert.ok(items.find((i) => i.id === "first_dance")?.done);
    assert.ok(!items.find((i) => i.id === "grand_entrance")?.done);
    assert.ok(items.find((i) => i.id === "ceremony")?.done);
    assert.ok(items.every((i) => i.href));
  });

  it("links missing items to a place to fill them", () => {
    const items = buildReadinessChecklist({
      source: "xos",
      guest_count: null,
      vendor_count: 0,
      planning_seeded: false,
      sections: [],
      songs: [],
    });
    const guests = items.find((i) => i.id === "guest_count");
    assert.equal(guests?.href.kind, "tab");
    assert.equal(guests && guests.href.kind === "tab" ? guests.href.tab : null, "overview");
  });
});

describe("buildDayOfPreview", () => {
  it("orders moments and attaches songs", () => {
    const rows = buildDayOfPreview({
      sections: [
        { id: "b", title: "First Dance", section_type: "timeline", time_label: "8pm", sort_order: 2 },
        { id: "a", title: "Cocktail", section_type: "timeline", time_label: "6pm", sort_order: 1 },
        { id: "h", title: "Headline", section_type: "headline", sort_order: 0 },
      ],
      songs: [
        { section_id: "b", title: "Song A", artist: "Artist", sort_order: 0 },
        { section_id: "b", title: "Skip", do_not_play: true, sort_order: 1 },
      ],
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.title, "Cocktail");
    assert.equal(rows[1]?.songs.length, 1);
    assert.equal(rows[1]?.songs[0]?.title, "Song A");
  });
});
