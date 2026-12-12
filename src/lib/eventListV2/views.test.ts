import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  endOfWeekYmd,
  matchesBuiltinView,
  sqlDateBoundsForView,
  type ViewMatchInput,
} from "./views.ts";

function base(partial: Partial<ViewMatchInput> = {}): ViewMatchInput {
  return {
    event_date: "2026-12-13",
    status_is_leads: false,
    staff_count: 1,
    attentionChips: [],
    money: { paid: 0, total: 1000 },
    todayYmd: "2026-12-11",
    ...partial,
  };
}

describe("matchesBuiltinView", () => {
  it("needs_attention requires chips", () => {
    assert.equal(matchesBuiltinView("needs_attention", base()), false);
    assert.equal(
      matchesBuiltinView("needs_attention", base({ attentionChips: [{ key: "x", label: "No status" }] })),
      true,
    );
  });

  it("today_week includes through Sunday", () => {
    // Fri Dec 11 → week ends Sun Dec 13
    assert.equal(endOfWeekYmd("2026-12-11"), "2026-12-13");
    assert.equal(matchesBuiltinView("today_week", base({ event_date: "2026-12-11" })), true);
    assert.equal(matchesBuiltinView("today_week", base({ event_date: "2026-12-13" })), true);
    assert.equal(matchesBuiltinView("today_week", base({ event_date: "2026-12-14" })), false);
  });

  it("upcoming / past / leads / unstaffed / balance_due", () => {
    assert.equal(matchesBuiltinView("upcoming", base({ event_date: "2026-12-20" })), true);
    assert.equal(matchesBuiltinView("past", base({ event_date: "2026-12-01" })), true);
    assert.equal(matchesBuiltinView("leads", base({ status_is_leads: true })), true);
    assert.equal(matchesBuiltinView("unstaffed", base({ staff_count: 0 })), true);
    assert.equal(matchesBuiltinView("unstaffed", base({ staff_count: 0, event_date: "2026-12-01" })), false);
    assert.equal(matchesBuiltinView("balance_due", base({ money: { paid: 100, total: 500 } })), true);
    assert.equal(
      matchesBuiltinView("balance_due", base({ money: { paid: 100, total: 500, status: { hide_financials: true } } })),
      false,
    );
  });
});

describe("sqlDateBoundsForView", () => {
  it("narrows upcoming and today_week", () => {
    assert.deepEqual(sqlDateBoundsForView("upcoming", "2026-12-11"), { from: "2026-12-11", to: null });
    assert.deepEqual(sqlDateBoundsForView("today_week", "2026-12-11"), {
      from: "2026-12-11",
      to: "2026-12-13",
    });
    assert.deepEqual(sqlDateBoundsForView("past", "2026-12-11"), { from: null, to: "2026-12-10" });
    assert.deepEqual(sqlDateBoundsForView("all", "2026-12-11"), { from: null, to: null });
  });
});
