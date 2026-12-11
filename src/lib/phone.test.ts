import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { displayPhone, formatPhone, toE164 } from "./phone.ts";

describe("phone helpers", () => {
  it("formatPhone keeps dashed save format", () => {
    assert.equal(formatPhone("9734799068"), "973-479-9068");
    assert.equal(formatPhone("19734799068"), "973-479-9068");
    assert.equal(formatPhone("(973) 479-9068"), "973-479-9068");
    assert.equal(formatPhone("+44 20 7946 0958"), "+44 20 7946 0958");
  });

  it("displayPhone uses parentheses for US numbers without changing non-US", () => {
    assert.equal(displayPhone("973-479-9068"), "(973) 479-9068");
    assert.equal(displayPhone("9734799068"), "(973) 479-9068");
    assert.equal(displayPhone("+1 (973) 479-9068"), "(973) 479-9068");
    assert.equal(displayPhone(null), "");
    assert.equal(displayPhone("+44 20 7946 0958"), "+44 20 7946 0958");
  });

  it("toE164 still produces +1…", () => {
    assert.equal(toE164("973-479-9068"), "+19734799068");
  });
});
