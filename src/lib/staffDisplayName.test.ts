import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { staffDisplayName, staffLegalName, staffOfficeName } from "./staffDisplayName.ts";

describe("staffDisplayName", () => {
  it("prefers stage name over legal name", () => {
    assert.equal(
      staffDisplayName({ first_name: "Dimitri", last_name: "Fontenelle", stage_name: "DJ Atomic" }),
      "DJ Atomic",
    );
  });

  it("falls back to legal name when stage is blank", () => {
    assert.equal(
      staffDisplayName({ first_name: "Dimitri", last_name: "Fontenelle", stage_name: "  " }),
      "Dimitri Fontenelle",
    );
  });

  it("uses fallback when nothing is set", () => {
    assert.equal(staffDisplayName({}), "Staff");
  });
});

describe("staffOfficeName", () => {
  it("shows stage primary with legal secondary when they differ", () => {
    const n = staffOfficeName({ first_name: "Dimitri", last_name: "Fontenelle", stage_name: "DJ Atomic" });
    assert.equal(n.primary, "DJ Atomic");
    assert.equal(n.secondary, "Dimitri Fontenelle");
    assert.equal(n.title, "DJ Atomic (Dimitri Fontenelle)");
  });

  it("omits secondary when stage equals legal", () => {
    const n = staffOfficeName({ first_name: "Drew", last_name: "Segura", stage_name: "Drew Segura" });
    assert.equal(n.primary, "Drew Segura");
    assert.equal(n.secondary, null);
  });

  it("legal name helper joins first and last", () => {
    assert.equal(staffLegalName({ first_name: "A", last_name: "B" }), "A B");
    assert.equal(staffLegalName({ first_name: null, last_name: "Solo" }), "Solo");
  });
});
