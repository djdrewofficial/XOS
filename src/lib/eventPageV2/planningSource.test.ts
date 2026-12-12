import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hasViboLink,
  normalizePlanningSource,
  planningSourceIsOverride,
  resolvePlanningSource,
} from "./planningSource.ts";

describe("resolvePlanningSource", () => {
  it("uses the stored column when set", () => {
    assert.equal(
      resolvePlanningSource({ planning_source: "vibo", planning_seeded: true, vibo_link: null }),
      "vibo",
    );
    assert.equal(
      resolvePlanningSource({ planning_source: "xos", planning_seeded: false, vibo_link: "https://vibo.example" }),
      "xos",
    );
  });

  it("derives Vibo from a link when nothing is stored", () => {
    assert.equal(
      resolvePlanningSource({ planning_seeded: false, vibo_link: " https://vibodj.app.link/x " }),
      "vibo",
    );
  });

  it("derives XOS from planning_seeded", () => {
    assert.equal(resolvePlanningSource({ planning_seeded: true }), "xos");
  });

  it("prefers seeded XOS over a Vibo link when deriving", () => {
    assert.equal(
      resolvePlanningSource({ planning_seeded: true, vibo_link: "https://vibodj.app.link/x" }),
      "xos",
    );
  });

  it("returns null when there is no signal", () => {
    assert.equal(resolvePlanningSource({}), null);
    assert.equal(resolvePlanningSource({ planning_seeded: false, vibo_link: "" }), null);
  });
});

describe("normalizePlanningSource / helpers", () => {
  it("rejects unknown stored values", () => {
    assert.equal(normalizePlanningSource("other"), null);
    assert.equal(normalizePlanningSource(null), null);
  });

  it("detects an explicit override", () => {
    assert.equal(
      planningSourceIsOverride({ planning_source: "vibo", planning_seeded: true }),
      true,
    );
    assert.equal(
      planningSourceIsOverride({ planning_source: "xos", planning_seeded: true }),
      false,
    );
  });

  it("hasViboLink trims", () => {
    assert.equal(hasViboLink("  "), false);
    assert.equal(hasViboLink("https://x"), true);
  });
});
