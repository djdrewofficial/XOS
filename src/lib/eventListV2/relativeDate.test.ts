import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatEventDateLabel, formatRelativeEventDate } from "./relativeDate.ts";

describe("relativeDate", () => {
  it("formats absolute and relative labels", () => {
    assert.equal(formatEventDateLabel("2026-12-13"), "Sun, Dec 13");
    assert.equal(formatRelativeEventDate("2026-12-13", "2026-12-11"), "In 2 days");
    assert.equal(formatRelativeEventDate("2026-12-11", "2026-12-11"), "Today");
    assert.equal(formatRelativeEventDate("2026-12-12", "2026-12-11"), "Tomorrow");
    assert.equal(formatRelativeEventDate("2026-12-10", "2026-12-11"), "Yesterday");
  });
});
