import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateEventSummary,
  computeEventBalance,
  decodeEventCursor,
  encodeEventCursor,
  mapEventSearchRow,
  parseArchivedMode,
  parseEventSearchFilters,
  parseEventSort,
} from "./mcp/eventQuery.ts";

describe("mcp eventQuery helpers", () => {
  it("parses filters, archived modes, and sort keys", () => {
    const filters = parseEventSearchFilters({
      limit: 999,
      offset: -3,
      date_from: "2027-01-01",
      date_to: "2027-12-31",
      status_ids: ["11111111-1111-4111-8111-111111111111"],
      status_names: ["Booked", "Pending"],
      event_type: "Wedding",
      client_name: "Ada Lovelace",
      archived: "only",
      sort: "event_date_asc",
      include_balance: true,
    });
    assert.equal(filters.limit, 500);
    assert.equal(filters.offset, 0);
    assert.equal(filters.date_from, "2027-01-01");
    assert.equal(filters.date_to, "2027-12-31");
    assert.deepEqual(filters.status_names, ["booked", "pending"]);
    assert.equal(filters.event_type, "Wedding");
    assert.equal(filters.archived, "only");
    assert.equal(filters.sort, "event_date_asc");
    assert.equal(filters.include_balance, true);
    assert.equal(parseArchivedMode({ archived: true }), "include");
    assert.equal(parseArchivedMode({}), "exclude");
    assert.equal(parseEventSort("created_at_desc"), "created_at_desc");
    assert.equal(parseEventSort("nope"), "event_date_desc");
  });

  it("encodes and decodes offset cursors", () => {
    const cursor = encodeEventCursor(50);
    assert.deepEqual(decodeEventCursor(cursor), { offset: 50 });
    assert.equal(decodeEventCursor("not-a-cursor"), null);
  });

  it("maps joined event rows and computes balances without profit", () => {
    const row = mapEventSearchRow({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      event_number: 42,
      name: "Ada & Charles",
      event_date: "2027-06-12",
      start_time: "17:00",
      end_time: "23:00",
      status_id: "s1",
      client_id: "c1",
      venue_id: "v1",
      event_type_id: "t1",
      package_id: "p1",
      package_price_locked: 2450,
      overtime_fee: 0,
      travel_fee: 0,
      discount1_amount: 0,
      discount2_amount: 0,
      status: { id: "s1", name: "Booked" },
      venue: { id: "v1", name: "Villa Toscana", setup_fee: 100 },
      event_type: { id: "t1", name: "Wedding" },
      package: { id: "p1", name: "The Xperience", default_price: 2000 },
      client: { id: "c1", first_name: "Ada", last_name: "Lovelace" },
      archived_at: null,
      created_at: "2026-01-01T00:00:00Z",
    });
    assert.equal(row.event_type, "Wedding");
    assert.equal(row.status, "Booked");
    assert.equal(row.venue, "Villa Toscana");
    assert.equal(row.primary_client, "Ada Lovelace");
    assert.equal(row.package, "The Xperience");

    const money = computeEventBalance({
      package_price_locked: 2450,
      venue_setup_fee: 100,
      addon_total: 2100,
      paid: 500,
    });
    assert.equal(money.total, 4650);
    assert.equal(money.paid, 500);
    assert.equal(money.balance_due, 4150);
    assert.equal("profit" in money, false);
  });

  it("aggregates summary buckets for a 2027 wedding count style query", () => {
    const summary = aggregateEventSummary(
      [
        {
          event_date: "2027-02-06",
          status_id: "booked",
          status_name: "Booked",
          event_type_id: "wedding",
          event_type_name: "Wedding",
          venue_id: "v1",
          venue_name: "Villa",
        },
        {
          event_date: "2027-03-27",
          status_id: "booked",
          status_name: "Booked",
          event_type_id: "wedding",
          event_type_name: "Wedding",
          venue_id: "v2",
          venue_name: "Other",
        },
        {
          event_date: "2027-05-14",
          status_id: "lead",
          status_name: "Lead",
          event_type_id: "wedding",
          event_type_name: "Wedding",
          venue_id: "v1",
          venue_name: "Villa",
        },
      ],
      ["status", "event_type", "month", "venue"],
    );
    assert.equal(summary.total, 3);
    assert.equal(summary.by_event_type[0]?.count, 3);
    assert.equal(summary.by_status.find((b) => b.label === "Booked")?.count, 2);
    assert.equal(summary.by_month.find((b) => b.key === "2027-02")?.count, 1);
    assert.equal(summary.by_venue.length, 2);
  });
});
