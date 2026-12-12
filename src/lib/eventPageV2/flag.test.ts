import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isEventPageV2ColumnMissing, readEventPageV2Flag } from "./flag.ts";

describe("readEventPageV2Flag", () => {
  it("is false when settings are missing", () => {
    assert.equal(readEventPageV2Flag(null), false);
    assert.equal(readEventPageV2Flag(undefined), false);
    assert.equal(readEventPageV2Flag({}), false);
  });

  it("reads the boolean when present", () => {
    assert.equal(readEventPageV2Flag({ event_page_v2: true }), true);
    assert.equal(readEventPageV2Flag({ event_page_v2: false }), false);
  });

  it("treats a missing-column error as false", () => {
    assert.equal(
      readEventPageV2Flag({ event_page_v2: true }, { message: "column event_page_v2 does not exist" }),
      false,
    );
    assert.equal(readEventPageV2Flag({ event_page_v2: true }, { code: "42703" }), false);
  });

  it("only treats the missing column as a missing column", () => {
    assert.equal(isEventPageV2ColumnMissing(null), false);
    assert.equal(isEventPageV2ColumnMissing({ message: "column company_settings.event_page_v2 does not exist", code: "42703" }), true);
    assert.equal(isEventPageV2ColumnMissing({ message: "permission denied for table company_settings", code: "42501" }), false);
  });
});
