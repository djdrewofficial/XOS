import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  adjacentMonthKeys,
  calendarTimingHeader,
  parseMonthParam,
} from "./dashboardCalendar.ts";

const root = join(import.meta.dirname, "../..");

describe("dashboard calendar month helpers", () => {
  it("parses YYYY-MM and builds adjacent keys", () => {
    assert.deepEqual(parseMonthParam("2026-03"), { year: 2026, month: 2, m: "2026-03" });
    assert.deepEqual(adjacentMonthKeys(2026, 2), { prevM: "2026-02", nextM: "2026-04" });
    assert.deepEqual(adjacentMonthKeys(2026, 0), { prevM: "2025-12", nextM: "2026-02" });
    assert.deepEqual(adjacentMonthKeys(2026, 11), { prevM: "2026-11", nextM: "2027-01" });
    const fallback = parseMonthParam("nope");
    assert.match(fallback.m, /^\d{4}-\d{2}$/);
  });

  it("formats Server-Timing marks", () => {
    assert.equal(calendarTimingHeader({ auth: 12.34, load: 200 }), "auth;dur=12.3, load;dur=200.0");
  });
});

describe("dashboard calendar route + client wiring", () => {
  it("exposes /api/dashboard/calendar and client-fetches months without router.push to /?m=", () => {
    const route = readFileSync(join(root, "src/app/api/dashboard/calendar/route.ts"), "utf8");
    const client = readFileSync(join(root, "src/components/dashboard/MonthCalendarClient.tsx"), "utf8");
    const page = readFileSync(join(root, "src/app/(app)/page.tsx"), "utf8");
    assert.match(route, /loadMonthCalendarPayload/);
    assert.match(route, /Server-Timing/);
    assert.match(route, /requireApiUser/);
    assert.match(client, /\/api\/dashboard\/calendar/);
    assert.match(client, /history\.replaceState/);
    assert.match(client, /Loading month/);
    assert.doesNotMatch(client, /router\.push\(`\/\?m=/);
    assert.match(page, /Suspense/);
    assert.match(page, /dashboard-timing/);
  });

  it("shares the loader between the widget and the API route", () => {
    const widgets = readFileSync(join(root, "src/components/dashboard/widgets.tsx"), "utf8");
    const loader = readFileSync(join(root, "src/lib/dashboardCalendar.ts"), "utf8");
    assert.match(widgets, /loadMonthCalendarPayload/);
    assert.match(widgets, /MonthCalendarClient/);
    assert.match(loader, /loadEventsByDate/);
    assert.match(loader, /employee_time_off/);
  });
});
