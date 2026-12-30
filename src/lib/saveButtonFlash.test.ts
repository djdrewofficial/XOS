import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shouldFlashSaved } from "./saveButtonFlash.ts";

describe("shouldFlashSaved", () => {
  it("flashes for legacy callers that omit success", () => {
    assert.equal(shouldFlashSaved(undefined), true);
  });

  it("flashes only when success is true", () => {
    assert.equal(shouldFlashSaved(true), true);
    assert.equal(shouldFlashSaved(false), false);
  });
});
