import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HelperAction } from "@/lib/helperSummary";
import { groupForHelperActions, groupHelpers } from "./helpers.ts";

describe("event page v2 helper grouping", () => {
  it("classifies helpers by action mix", () => {
    assert.equal(groupForHelperActions([{ type: "set_status" } as HelperAction]), "change_status");
    assert.equal(groupForHelperActions([{ type: "send_email" } as HelperAction]), "send");
    assert.equal(
      groupForHelperActions([
        { type: "set_status" } as HelperAction,
        { type: "send_sms" } as HelperAction,
      ]),
      "change_status_and_send",
    );
    assert.equal(groupForHelperActions([]), "other");
  });

  it("buckets helpers in menu order and drops empty groups", () => {
    const groups = groupHelpers([
      { id: "1", title: "Lead", button_text: "Active Lead", actions: [{ type: "set_status" } as HelperAction] },
      { id: "2", title: "Contract", button_text: "Send Contract", actions: [{ type: "send_email" } as HelperAction] },
      { id: "3", title: "Booked", button_text: "Mark Booked", actions: [
        { type: "set_status" } as HelperAction,
        { type: "send_email" } as HelperAction,
      ] },
    ]);
    assert.deepEqual(
      groups.map((g) => g.group),
      ["change_status", "change_status_and_send", "send"],
    );
    assert.equal(groups[0].helpers[0].id, "1");
    assert.equal(groups[1].helpers[0].id, "3");
    assert.equal(groups[2].helpers[0].id, "2");
  });
});
