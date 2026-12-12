import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONFIRM_ARM_MS, confirmStep } from "./sendConfirm.ts";

describe("two-step send confirm", () => {
  it("first submit only arms the review step", () => {
    assert.equal(confirmStep({ awaiting: false, armedAt: 0, reviewedBody: "" }, "hi", 1000), "arm");
  });

  it("a double click (second submit right after arming) does not send", () => {
    const armedAt = 10_000;
    assert.equal(confirmStep({ awaiting: true, armedAt, reviewedBody: "hi" }, "hi", armedAt + 80), "ignore");
    assert.equal(confirmStep({ awaiting: true, armedAt, reviewedBody: "hi" }, "hi", armedAt + CONFIRM_ARM_MS - 1), "ignore");
  });

  it("a deliberate confirm after the arm window sends", () => {
    const armedAt = 10_000;
    assert.equal(confirmStep({ awaiting: true, armedAt, reviewedBody: "hi" }, "hi", armedAt + CONFIRM_ARM_MS), "send");
  });

  it("editing the message after review re-arms instead of sending unseen text", () => {
    assert.equal(confirmStep({ awaiting: true, armedAt: 0, reviewedBody: "hi" }, "hi there", 99_999), "arm");
  });
});
