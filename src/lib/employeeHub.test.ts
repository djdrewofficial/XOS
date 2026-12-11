import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canAddEvent,
  canUseGlobalSearch,
  employeeHubNavItems,
  fieldStaffMayAccessModule,
  FIELD_STAFF_OFFICE_MODULES,
} from "./employeeHub.ts";
import { DEFAULT_ROLE_PERMISSIONS, moduleForPath } from "./permissions.ts";
import type { Access } from "./permissions.ts";

describe("employee hub TopBar gates", () => {
  it("hides Add Event for field staff even with events:edit", () => {
    assert.equal(canAddEvent({ fieldStaff: true, can: { events: "edit" } }), false);
  });

  it("shows Add Event for office with events:edit", () => {
    assert.equal(canAddEvent({ fieldStaff: false, can: { events: "edit" } }), true);
    assert.equal(canAddEvent({ fieldStaff: false, can: { events: "view" } }), false);
  });

  it("hides global search for field staff", () => {
    assert.equal(canUseGlobalSearch(true), false);
    assert.equal(canUseGlobalSearch(false), true);
  });

  it("TopBar and layout pass can + fieldStaff", () => {
    const top = readFileSync(join(process.cwd(), "src/components/TopBar.tsx"), "utf8");
    assert.match(top, /canAddEvent/);
    assert.match(top, /fieldStaff/);
    assert.match(top, /canUseGlobalSearch/);
    const layout = readFileSync(join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");
    assert.match(layout, /fieldStaff=\{!!me\?\.fieldStaff\}/);
    assert.match(layout, /<TopBar can=\{me\?\.can\} fieldStaff=\{!!me\?\.fieldStaff\}/);
  });
});

describe("employee hub nav", () => {
  it("always includes hub core items; optional only when granted", () => {
    const none: Record<string, Access> = {
      dashboard: "view",
      events: "view",
      inbox: "none",
      equipment: "none",
    };
    const items = employeeHubNavItems(none);
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("Home"));
    assert.ok(labels.includes("My Events"));
    assert.ok(labels.includes("My Contacts"));
    assert.ok(labels.includes("My Hours"));
    assert.ok(labels.includes("My Pay"));
    assert.ok(labels.includes("Receipts"));
    assert.ok(labels.includes("Time Off"));
    assert.ok(labels.includes("My Account"));
    assert.ok(!labels.includes("Inbox"));
    assert.ok(!labels.includes("Equipment"));
    // Optional modules sit after Home / My Events / My Contacts
    assert.ok(labels.indexOf("My Contacts") < labels.indexOf("My Hours"));

    const withOptional = employeeHubNavItems({
      ...none,
      inbox: "view",
      equipment: "edit",
    });
    const optLabels = withOptional.map((i) => i.label);
    assert.ok(optLabels.includes("Inbox"));
    assert.ok(optLabels.includes("Equipment"));
    assert.ok(optLabels.indexOf("My Contacts") < optLabels.indexOf("Inbox"));
    assert.ok(optLabels.indexOf("Inbox") < optLabels.indexOf("My Hours"));
  });

  it("Sidebar uses field staff hub, not filtered office SECTIONS", () => {
    const side = readFileSync(join(process.cwd(), "src/components/Sidebar.tsx"), "utf8");
    assert.match(side, /employeeHubNavItems/);
    assert.match(side, /fieldStaff/);
    assert.match(side, /Employee hub/);
  });
});

describe("field staff middleware module gate", () => {
  it("blocks office modules even when can.view (venues)", () => {
    const can: Record<string, Access> = {
      dashboard: "view",
      events: "view",
      venues: "view",
      inbox: "none",
      equipment: "view",
    };
    assert.equal(fieldStaffMayAccessModule("dashboard", can), true);
    assert.equal(fieldStaffMayAccessModule("events", can), true);
    assert.equal(fieldStaffMayAccessModule("venues", can), false);
    assert.equal(fieldStaffMayAccessModule("employees", can), false);
    assert.equal(fieldStaffMayAccessModule("equipment", can), true);
    assert.equal(fieldStaffMayAccessModule("inbox", can), false);
    assert.ok(FIELD_STAFF_OFFICE_MODULES.has("venues"));
  });

  it("allows inbox when granted", () => {
    assert.equal(
      fieldStaffMayAccessModule("inbox", { inbox: "view", dashboard: "view", events: "view" }),
      true,
    );
  });

  it("middleware imports fieldStaffMayAccessModule", () => {
    const mw = readFileSync(join(process.cwd(), "src/middleware.ts"), "utf8");
    assert.match(mw, /fieldStaffMayAccessModule/);
    assert.match(mw, /isFieldStaffRole/);
    assert.match(mw, /\/events\/new/);
  });

  it("search API refuses field staff", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/search/route.ts"), "utf8");
    assert.match(src, /me\.fieldStaff/);
    assert.match(src, /status:\s*403/);
  });

  it("/my/* routes are not module-gated", () => {
    assert.equal(moduleForPath("/my/hours"), null);
    assert.equal(moduleForPath("/my/pay"), null);
    assert.equal(moduleForPath("/my/receipts"), null);
    assert.equal(moduleForPath("/my/contacts"), null);
    assert.equal(moduleForPath("/account/time-off"), null);
  });
});

describe("employee role inbox default", () => {
  it("defaults employee inbox to none (matches production + 00246)", () => {
    assert.equal(DEFAULT_ROLE_PERMISSIONS.employee.inbox, "none");
    const mig = readFileSync(
      join(process.cwd(), "supabase/migrations/00246_employee_inbox_none.sql"),
      "utf8",
    );
    assert.match(mig, /role = 'employee'/);
    assert.match(mig, /module = 'inbox'/);
    assert.match(mig, /access = 'none'/);
  });
});
