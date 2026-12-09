import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeAbsoluteHttpUrl, safeRelativePath } from "./safeRedirect.ts";
import { companyLocalDate, companyLocalInstant } from "./companyTimezone.ts";
import { isMissedPunch } from "./timeClock.ts";
import { sanitizeDocumentHtml } from "./documentBlocks.ts";
import { mcpScopesFromAccess } from "./mcp/oauth/roleScopes.ts";

describe("safeRedirect", () => {
  it("allows absolute https and same-origin relative paths", () => {
    assert.equal(safeAbsoluteHttpUrl("https://pay.example/x"), "https://pay.example/x");
    assert.equal(safeAbsoluteHttpUrl("javascript:alert(1)"), null);
    assert.equal(safeRelativePath("/welcome/abc"), "/welcome/abc");
    assert.equal(safeRelativePath("//evil"), null);
  });
});

describe("companyTimezone + isMissedPunch", () => {
  it("builds a company-local instant and flags missed punches in that zone", () => {
    assert.equal(companyLocalDate("UTC", new Date("2026-06-12T23:30:00Z")), "2026-06-12");
    const start = companyLocalInstant("2026-06-12", "18:00", "America/New_York");
    assert.ok(start);
    // 18:00 ET on Jun 12 2026 is 22:00 UTC (EDT).
    assert.equal(start!.toISOString(), "2026-06-12T22:00:00.000Z");
    assert.equal(
      isMissedPunch({
        eventDate: "2026-06-12",
        startTime: "18:00",
        graceMinutes: 0,
        hasInPunch: false,
        timeZone: "America/New_York",
        now: new Date("2026-06-12T22:01:00Z"),
      }),
      true,
    );
    assert.equal(
      isMissedPunch({
        eventDate: "2026-06-12",
        startTime: "18:00",
        graceMinutes: 0,
        hasInPunch: false,
        timeZone: "America/New_York",
        now: new Date("2026-06-12T21:59:00Z"),
      }),
      false,
    );
  });
});

describe("sanitizeDocumentHtml", () => {
  it("strips script and event handlers", () => {
    const out = sanitizeDocumentHtml(`<p onclick="x">hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>`);
    assert.equal(out.includes("script"), false);
    assert.equal(out.includes("onclick"), false);
    assert.equal(out.includes("javascript:"), false);
    assert.equal(out.includes("hi"), true);
  });
});

describe("mcpScopesFromAccess (H5)", () => {
  it("does not grant delete/comms from events:edit alone", () => {
    const scopes = mcpScopesFromAccess({ events: "edit", clients: "view", inbox: "none", documents: "none", settings: "none", payments: "none", payroll: "none" } as Record<string, "none" | "view" | "edit">);
    assert.equal(scopes.includes("write.events"), true);
    assert.equal(scopes.includes("delete"), false);
    assert.equal(scopes.includes("comms.sms"), false);
    assert.equal(scopes.includes("helpers.run"), false);
  });
});
