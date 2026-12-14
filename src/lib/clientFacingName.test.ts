import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveClientFacingName } from "./clientFacingName.ts";

describe("resolveClientFacingName", () => {
  it("uses client_facing_name when set and non-empty", () => {
    assert.equal(
      resolveClientFacingName(
        "Toscana Xpress Package (Before Dec 2026)",
        "Toscana Xpress Package",
      ),
      "Toscana Xpress Package",
    );
  });

  it("falls back to name when client_facing_name is an empty string", () => {
    assert.equal(
      resolveClientFacingName("Toscana Xpress Package (Before Dec 2026)", ""),
      "Toscana Xpress Package (Before Dec 2026)",
    );
  });

  it("falls back to name when client_facing_name is null", () => {
    assert.equal(
      resolveClientFacingName("The Xperience", null),
      "The Xperience",
    );
  });

  it("falls back to name when client_facing_name is undefined", () => {
    assert.equal(
      resolveClientFacingName("The Xperience", undefined),
      "The Xperience",
    );
  });
});
