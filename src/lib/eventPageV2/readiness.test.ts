import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDayOfPreview,
  buildReadinessChecklist,
  readinessIsClean,
  readinessOpenCount,
  type ReadinessInput,
  type ReadinessSection,
} from "./readiness.ts";

function sec(id: string, title: string, over: Partial<ReadinessSection> = {}): ReadinessSection {
  return { id, title, section_type: "timeline", time_label: null, time_enabled: false, client_notes: null, ...over };
}

/** A fully planned XOS wedding: every checklist item has the data that proves it. */
function readyXos(over: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    source: "xos",
    guest_count: 120,
    vendor_count: 2,
    planning_seeded: true,
    sections: [
      sec("h", "Reception", { section_type: "headline" }),
      sec("e", "Couple Entrance", { time_enabled: true, time_label: "7:00 PM", client_notes: "Mr. & Mrs. Smith" }),
      sec("f", "First Dance", { time_enabled: true, time_label: "7:15 PM" }),
      sec("p", "Processional", { time_label: null }),
      sec("fd", "Father Daughter Dance"),
    ],
    songs: [
      { section_id: "f", title: "At Last" },
      { section_id: "p", title: "Canon in D" },
      { section_id: "fd", title: "My Girl" },
    ],
    ...over,
  };
}

const item = (items: ReturnType<typeof buildReadinessChecklist>, id: string) => items.find((i) => i.id === id);

describe("buildReadinessChecklist — XOS Planner", () => {
  it("is clean only when every item has data", () => {
    const items = buildReadinessChecklist(readyXos());
    assert.deepEqual(items.filter((i) => !i.done).map((i) => i.id), []);
    assert.equal(readinessIsClean(items), true);
  });

  it("never reports ready with no planning source (guests + vendors alone are not enough)", () => {
    const items = buildReadinessChecklist({ source: null, guest_count: 100, vendor_count: 3, sections: [], songs: [] });
    assert.equal(item(items, "planning_source")?.done, false);
    assert.equal(readinessIsClean(items), false);
  });

  it("never reports ready while demo mode is on", () => {
    const items = buildReadinessChecklist(readyXos({ demo_mode: true }));
    assert.equal(item(items, "demo_mode")?.done, false);
    assert.equal(readinessIsClean(items), false);
  });

  it("requires a started planner", () => {
    const items = buildReadinessChecklist(readyXos({ planning_seeded: false, sections: [], songs: [] }));
    assert.equal(item(items, "planner_seeded")?.done, false);
    assert.equal(readinessIsClean(items), false);
  });

  it("an empty seeded planner is not ready (no timeline, entrance or first dance)", () => {
    const items = buildReadinessChecklist(readyXos({ sections: [], songs: [] }));
    assert.equal(item(items, "timeline_times")?.done, false);
    assert.equal(item(items, "grand_entrance")?.done, false);
    assert.equal(item(items, "first_dance")?.done, false);
  });

  it("timeline times: every time-enabled moment needs a time", () => {
    const base = readyXos();
    const sections = base.sections.map((s) => (s.id === "f" ? { ...s, time_label: "  " } : s));
    const items = buildReadinessChecklist({ ...base, sections });
    assert.equal(item(items, "timeline_times")?.done, false);
    assert.match(item(items, "timeline_times")?.detail ?? "", /1 of 2/);
  });

  it("timeline times: with no time-enabled moments, the Google Drive timeline is required", () => {
    const base = readyXos();
    const sections = base.sections.map((s) => ({ ...s, time_enabled: false }));
    assert.equal(item(buildReadinessChecklist({ ...base, sections }), "timeline_times")?.done, false);
    assert.equal(
      item(buildReadinessChecklist({ ...base, sections, gdrive_timeline: "https://docs.google.com/x" }), "timeline_times")?.done,
      true,
    );
  });

  it("first dance needs a playable song (notes or do-not-play songs do not count)", () => {
    const base = readyXos();
    const songs = base.songs.map((s) => (s.section_id === "f" ? { ...s, do_not_play: true } : s));
    assert.equal(item(buildReadinessChecklist({ ...base, songs }), "first_dance")?.done, false);
  });

  it("special dances: every present moment needs a song or note", () => {
    const base = readyXos({
      sections: [...readyXos().sections, sec("ms", "Mother Son Dance")],
    });
    assert.equal(item(buildReadinessChecklist(base), "special_dances")?.done, false);
  });

  it("ceremony: a time alone is not enough", () => {
    const base = readyXos();
    const songs = base.songs.filter((s) => s.section_id !== "p");
    const sections = base.sections.map((s) => (s.id === "p" ? { ...s, time_label: "5:00 PM" } : s));
    assert.equal(item(buildReadinessChecklist({ ...base, sections, songs }), "ceremony")?.done, false);
  });

  it("moments the couple deleted in the app do not block readiness", () => {
    const base = readyXos();
    const sections = [...base.sections, sec("ms", "Mother Son Dance", { deleted_by_host_at: "2026-01-01T00:00:00Z" })];
    assert.equal(readinessIsClean(buildReadinessChecklist({ ...base, sections })), true);
  });

  it("deleting the only first dance moment does not make it ready", () => {
    const base = readyXos();
    const sections = base.sections.map((s) => (s.id === "f" ? { ...s, deleted_by_host_at: "2026-01-01T00:00:00Z" } : s));
    assert.equal(item(buildReadinessChecklist({ ...base, sections }), "first_dance")?.done, false);
  });

  it("missing guest count links to Overview", () => {
    const items = buildReadinessChecklist(readyXos({ guest_count: null }));
    const guests = item(items, "guest_count");
    assert.equal(guests?.done, false);
    assert.deepEqual(guests?.href, { kind: "tab", tab: "overview" });
    assert.ok(items.every((i) => i.href));
  });

  it("open count matches the open items", () => {
    const items = buildReadinessChecklist(readyXos({ guest_count: 0, vendor_count: 0 }));
    assert.equal(readinessOpenCount(items), 2);
  });
});

describe("buildReadinessChecklist — Vibo", () => {
  const vibo = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
    source: "vibo",
    guest_count: 120,
    vendor_count: 2,
    vibo_link: "https://vibodj.app.link/x",
    gdrive_timeline: "https://docs.google.com/x",
    vibo_pdf_count: 1,
    sections: [],
    songs: [],
    ...over,
  });

  it("is clean with link, export PDF, timeline, guests and vendors", () => {
    assert.equal(readinessIsClean(buildReadinessChecklist(vibo())), true);
  });

  it("missing link, export or timeline each keep it open", () => {
    for (const [over, id] of [
      [{ vibo_link: " " }, "vibo_link"],
      [{ vibo_pdf_count: 0 }, "vibo_export"],
      [{ gdrive_timeline: null }, "vibo_timeline"],
    ] as const) {
      const items = buildReadinessChecklist(vibo(over));
      assert.equal(item(items, id)?.done, false, id);
      assert.equal(readinessIsClean(items), false, id);
    }
  });

  it("ignores stray XOS planner rows (Vibo is the source)", () => {
    const items = buildReadinessChecklist(vibo({ sections: [sec("f", "First Dance")], planning_seeded: true }));
    assert.equal(item(items, "first_dance"), undefined);
  });

  it("demo mode keeps a Vibo event open too", () => {
    assert.equal(readinessIsClean(buildReadinessChecklist(vibo({ demo_mode: true }))), false);
  });
});

describe("buildDayOfPreview", () => {
  it("orders moments, attaches playable songs, skips headlines and deleted moments", () => {
    const rows = buildDayOfPreview({
      sections: [
        { id: "b", title: "First Dance", section_type: "timeline", time_label: "8pm", sort_order: 2 },
        { id: "a", title: "Cocktail", section_type: "timeline", time_label: "6pm", sort_order: 1 },
        { id: "h", title: "Headline", section_type: "headline", sort_order: 0 },
        { id: "d", title: "Cake Cutting", section_type: "timeline", time_label: "9pm", sort_order: 3, deleted_by_host_at: "2026-01-01" },
      ],
      songs: [
        { section_id: "b", title: "Song A", artist: "Artist", sort_order: 0 },
        { section_id: "b", title: "Skip", do_not_play: true, sort_order: 1 },
      ],
    });
    assert.deepEqual(rows.map((r) => r.title), ["Cocktail", "First Dance"]);
    assert.deepEqual(rows[1]?.songs, [{ title: "Song A", artist: "Artist" }]);
  });
});
