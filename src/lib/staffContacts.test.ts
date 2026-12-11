import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  contactDisplayName,
  filterContactsByWhen,
  groupContactsByEvent,
  isPlannerRole,
  isUpcomingEventDate,
  parseStaffContactsWhen,
  sortStaffContacts,
  type StaffContactRow,
} from "./staffContacts.ts";

function row(partial: Partial<StaffContactRow> & Pick<StaffContactRow, "eventClientId" | "eventId" | "clientId">): StaffContactRow {
  return {
    eventName: "Event",
    eventDate: "2026-12-10",
    archivedAt: null,
    role: "Client",
    isPrimary: false,
    firstName: "Ada",
    lastName: "Lovelace",
    cellPhone: "555-0100",
    email: "ada@example.com",
    organization: null,
    ...partial,
  };
}

describe("staffContacts helpers", () => {
  it("parses when filter (default all)", () => {
    assert.equal(parseStaffContactsWhen(undefined), "all");
    assert.equal(parseStaffContactsWhen("upcoming"), "upcoming");
    assert.equal(parseStaffContactsWhen("past"), "past");
    assert.equal(parseStaffContactsWhen("nope"), "all");
  });

  it("detects planner role case-insensitively", () => {
    assert.equal(isPlannerRole("Planner"), true);
    assert.equal(isPlannerRole(" planner "), true);
    assert.equal(isPlannerRole("Bride"), false);
  });

  it("treats undated events as upcoming", () => {
    assert.equal(isUpcomingEventDate(null, "2026-12-06"), true);
    assert.equal(isUpcomingEventDate("2026-12-06", "2026-12-06"), true);
    assert.equal(isUpcomingEventDate("2026-12-05", "2026-12-06"), false);
  });

  it("filters upcoming vs past and drops archived", () => {
    const rows = [
      row({ eventClientId: "1", eventId: "a", clientId: "c1", eventDate: "2026-12-20" }),
      row({ eventClientId: "2", eventId: "b", clientId: "c2", eventDate: "2026-11-01" }),
      row({
        eventClientId: "3",
        eventId: "c",
        clientId: "c3",
        eventDate: "2026-12-20",
        archivedAt: "2026-01-01",
      }),
    ];
    assert.equal(filterContactsByWhen(rows, "upcoming", "2026-12-06").length, 1);
    assert.equal(filterContactsByWhen(rows, "past", "2026-12-06").length, 1);
    assert.equal(filterContactsByWhen(rows, "all", "2026-12-06").length, 2);
  });

  it("sorts upcoming soonest first, past most-recent first, planners after couple", () => {
    const today = "2026-12-06";
    const rows = [
      row({
        eventClientId: "p",
        eventId: "e1",
        clientId: "cp",
        eventDate: "2026-12-10",
        role: "Planner",
        firstName: "Pat",
        isPrimary: false,
      }),
      row({
        eventClientId: "b",
        eventId: "e1",
        clientId: "cb",
        eventDate: "2026-12-10",
        role: "Bride",
        firstName: "Bri",
        isPrimary: true,
      }),
      row({
        eventClientId: "old",
        eventId: "e0",
        clientId: "co",
        eventDate: "2026-01-01",
        firstName: "Old",
      }),
      row({
        eventClientId: "soon",
        eventId: "e2",
        clientId: "cs",
        eventDate: "2026-12-07",
        firstName: "Soon",
      }),
    ];
    const sorted = sortStaffContacts(rows, today);
    assert.deepEqual(
      sorted.map((r) => r.eventClientId),
      ["soon", "b", "p", "old"],
    );
  });

  it("groups by event preserving sort order", () => {
    const today = "2026-12-06";
    const sorted = sortStaffContacts(
      [
        row({ eventClientId: "1", eventId: "e2", clientId: "a", eventDate: "2026-12-08", eventName: "B" }),
        row({ eventClientId: "2", eventId: "e1", clientId: "b", eventDate: "2026-12-07", eventName: "A" }),
        row({ eventClientId: "3", eventId: "e1", clientId: "c", eventDate: "2026-12-07", eventName: "A", role: "Planner" }),
      ],
      today,
    );
    const groups = groupContactsByEvent(sorted);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].eventId, "e1");
    assert.equal(groups[0].contacts.length, 2);
    assert.equal(groups[1].eventId, "e2");
  });

  it("display name trims empty parts", () => {
    assert.equal(contactDisplayName({ firstName: "Ada", lastName: "" }), "Ada");
    assert.equal(contactDisplayName({ firstName: "", lastName: "" }), "Contact");
  });
});
