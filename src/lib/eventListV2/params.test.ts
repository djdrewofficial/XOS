import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  eventListQueryString,
  filtersFromQuery,
  parseEventListSearchParams,
  queryFromSavedFilters,
} from "./params.ts";

describe("parseEventListSearchParams", () => {
  it("defaults to needs_attention", () => {
    const q = parseEventListSearchParams({});
    assert.equal(q.view, "needs_attention");
    assert.equal(q.page, 1);
    assert.equal(q.sort, "date");
    assert.equal(q.showArchived, false);
  });

  it("parses filters and ignores bad ids", () => {
    const q = parseEventListSearchParams({
      view: "upcoming",
      q: "villa",
      status: "not-a-uuid",
      venue: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      page: "2",
      show: "archived",
      sort: "name",
    });
    assert.equal(q.view, "upcoming");
    assert.equal(q.q, "villa");
    assert.equal(q.statusId, null);
    assert.equal(q.venueId, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    assert.equal(q.page, 2);
    assert.equal(q.showArchived, true);
    assert.equal(q.sort, "name");
  });

  it("round-trips shareable query strings", () => {
    const q = parseEventListSearchParams({
      view: "balance_due",
      q: "altman",
      from: "2026-12-01",
      to: "2026-12-31",
      page: "3",
    });
    const qs = eventListQueryString(q);
    assert.ok(qs.includes("view=balance_due"));
    assert.ok(qs.includes("q=altman"));
    assert.ok(qs.includes("page=3"));
    const again = parseEventListSearchParams(new URLSearchParams(qs.slice(1)));
    assert.equal(again.view, "balance_due");
    assert.equal(again.q, "altman");
    assert.equal(again.page, 3);
  });

  it("restores a saved filter blob", () => {
    const q = queryFromSavedFilters({
      view: "leads",
      q: "lead",
      statusId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    assert.equal(q.view, "leads");
    assert.equal(q.q, "lead");
    assert.equal(q.statusId, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    assert.equal(filtersFromQuery(q).view, "leads");
  });
});
