import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crewStatusSteps, nextCrewAction } from "./crewStatus.ts";

describe("crewStatusSteps", () => {
  it("marks Assigned done and Notified as next when fresh", () => {
    const steps = crewStatusSteps({});
    assert.equal(steps[0]!.id, "assigned");
    assert.equal(steps[0]!.done, true);
    assert.equal(steps[1]!.isNext, true);
    assert.equal(steps[1]!.needsConfirm, true);
  });

  it("advances to Checked in after confirm", () => {
    const next = nextCrewAction({
      notified_at: "2026-01-01",
      confirmed_at: "2026-01-02",
    });
    assert.equal(next?.id, "checked_in");
    assert.equal(next?.needsConfirm, false);
  });

  it("has no next action when fully checked out", () => {
    assert.equal(
      nextCrewAction({
        notified_at: "a",
        confirmed_at: "b",
        checked_in_at: "c",
        checked_out_at: "d",
      }),
      null,
    );
  });
});
