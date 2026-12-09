/* DJs (employee tier) have events:view, not edit. Read-only mobile endpoints
   used by the couple app's staff mode must gate staff at "view" so 00256's
   module checks don't lock field staff out of screens they could already see. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { resolveAccessMap } from "./permissions.ts";

const read = (p: string) => readFileSync(new URL(`../app/api/mobile/${p}`, import.meta.url), "utf8");

function handlerBody(src: string, method: "GET" | "POST"): string {
  const start = src.indexOf(`export async function ${method}(`);
  assert.ok(start >= 0, `${method} handler not found`);
  const next = src.indexOf("export async function", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

describe("mobile staff read gates", () => {
  it("field staff only have events:view by default", () => {
    assert.equal(resolveAccessMap("employee", [], []).events, "view");
  });

  it("planner-timeline GET needs view; POST needs edit", () => {
    const src = read("planner-timeline/route.ts");
    assert.match(handlerBody(src, "GET"), /authedSession\(token, eventId, "view"\)/);
    assert.match(handlerBody(src, "POST"), /authedSession\(token, eventId, "edit"\)/);
  });

  it("addable-sections GET gates staff at view", () => {
    const src = read("planning/addable-sections/route.ts");
    assert.match(handlerBody(src, "GET"), /enforceStaffModuleForEventRole\([^)]*"events", "view"\)/);
  });
});
