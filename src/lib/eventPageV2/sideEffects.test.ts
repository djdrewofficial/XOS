import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HelperAction } from "@/lib/helperSummary";
import { sideEffectLines, sideEffectSummary } from "./sideEffects.ts";

const a = (type: string, extra: Partial<HelperAction> = {}) =>
  ({ type, ...extra }) as HelperAction;

describe("send-confirm side-effect summary", () => {
  it("ignores send actions and lists status / journey / note effects", () => {
    const lines = sideEffectLines(
      [
        a("set_status", { status_id: "s1" }),
        a("send_email", { template_id: "t1" }),
        a("start_journey", { journey_type_id: "j1" } as HelperAction),
        a("add_note"),
        a("mark_staff_notified"),
      ],
      {
        statuses: { s1: "Booked EV" },
        journeys: { j1: "Venue Partner" },
        staffNames: ["Dimitri"],
      },
    );
    assert.deepEqual(lines, [
      "sets status to Booked EV",
      "starts journey Venue Partner",
      "adds an entry to Activity",
      "marks Dimitri as notified",
    ]);
  });

  it("builds a single 'This also …' sentence", () => {
    assert.equal(
      sideEffectSummary([a("mark_staff_notified")], { staffNames: ["Dimitri"] }),
      "This also marks Dimitri as notified.",
    );
    assert.equal(
      sideEffectSummary(
        [a("set_status", { status_id: "s1" }), a("add_note")],
        { statuses: { s1: "Booked" } },
      ),
      "This also sets status to Booked and adds an entry to Activity.",
    );
    assert.equal(sideEffectSummary([a("send_email")]), null);
    assert.equal(sideEffectSummary([]), null);
  });

  it("joins three or more effects with commas", () => {
    const text = sideEffectSummary(
      [a("set_status", { status_id: "s1" }), a("add_note"), a("demo_mode_off")],
      { statuses: { s1: "Booked" } },
    );
    assert.equal(
      text,
      "This also sets status to Booked, adds an entry to Activity, and turns Demo Mode off.",
    );
  });
});
