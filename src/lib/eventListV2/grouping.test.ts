import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupEventRows } from "./grouping.ts";

describe("groupEventRows", () => {
  it("puts attention rows first, then Today / Tomorrow / This week / Later", () => {
    const groups = groupEventRows(
      [
        {
          id: "later",
          event_date: "2026-12-20",
          attentionChips: [],
        },
        {
          id: "attn",
          event_date: "2026-12-20",
          attentionChips: [{ key: "x", label: "No status" }],
        },
        {
          id: "today",
          event_date: "2026-12-11",
          attentionChips: [],
        },
        {
          id: "tomorrow",
          event_date: "2026-12-12",
          attentionChips: [],
        },
        {
          id: "week",
          event_date: "2026-12-13",
          attentionChips: [],
        },
      ],
      { todayYmd: "2026-12-11", view: "upcoming" },
    );
    assert.deepEqual(
      groups.map((g) => g.id),
      ["needs_attention", "today", "tomorrow", "this_week", "later"],
    );
    assert.equal(groups[0].rows[0].id, "attn");
    assert.ok(groups[0].label.includes("1 event"));
  });

  it("groups past view by month", () => {
    const groups = groupEventRows(
      [
        { id: "a", event_date: "2026-11-05", attentionChips: [] },
        { id: "b", event_date: "2026-12-01", attentionChips: [{ key: "x", label: "No status" }] },
        { id: "c", event_date: "2026-11-20", attentionChips: [] },
      ],
      { todayYmd: "2026-12-11", view: "past" },
    );
    assert.equal(groups[0].id, "month:2026-12");
    assert.equal(groups[1].id, "month:2026-11");
    assert.equal(groups[1].rows.length, 2);
  });

  it("groups the Needs attention view by date, and past rows elsewhere as Earlier", () => {
    const chips = [{ key: "x", label: "No crew assigned" }];
    const attention = groupEventRows(
      [
        { id: "t", event_date: "2026-12-11", attentionChips: chips },
        { id: "l", event_date: "2027-01-20", attentionChips: chips },
      ],
      { todayYmd: "2026-12-11", view: "needs_attention" },
    );
    assert.deepEqual(
      attention.map((g) => g.id),
      ["today", "later"],
    );

    const all = groupEventRows(
      [
        { id: "old", event_date: "2025-06-01", attentionChips: [] },
        { id: "soon", event_date: "2026-12-12", attentionChips: [] },
      ],
      { todayYmd: "2026-12-11", view: "all" },
    );
    assert.deepEqual(
      all.map((g) => g.id),
      ["earlier", "tomorrow"],
    );
  });
});

