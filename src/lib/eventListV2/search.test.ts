import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clientCandidateOrFilter,
  clientMatchesSearch,
  eventMatchesSearch,
  eventNumberFromSearch,
  eventSearchOrFilter,
} from "./search.ts";
import { sanitizeSearch } from "./params.ts";

const event = {
  name: "Sarah & Gabriel's Wedding",
  event_number: 4821,
  client: { first_name: "Sarah", last_name: "Altman", email: "sarah@example.com" },
  venue: { name: "Villa Toscana Miami" },
};

describe("eventMatchesSearch", () => {
  it("matches name, number, client full name or email, and venue", () => {
    assert.equal(eventMatchesSearch(event, "gabriel"), true);
    assert.equal(eventMatchesSearch(event, "4821"), true);
    assert.equal(eventMatchesSearch(event, "#4821"), true);
    assert.equal(eventMatchesSearch(event, "sarah altman"), true);
    assert.equal(eventMatchesSearch(event, "rah alt"), true);
    assert.equal(eventMatchesSearch(event, "@example"), true);
    assert.equal(eventMatchesSearch(event, "toscana"), true);
    assert.equal(eventMatchesSearch(event, "482"), false);
    assert.equal(eventMatchesSearch(event, "quince"), false);
    assert.equal(eventMatchesSearch(event, ""), true);
  });
});

describe("SQL search filters", () => {
  it("builds an or clause from a sanitized term and id lists", () => {
    const clause = eventSearchOrFilter("4821", {
      clientIds: ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"],
      venueIds: [],
    });
    assert.equal(
      clause,
      "name.ilike.%4821%,event_number.eq.4821,client_id.in.(aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)",
    );
  });

  it("cannot inject extra filters through the search box", () => {
    const q = sanitizeSearch('x),status_id.eq.(1"*%\\');
    assert.equal(/[,()*%\\"]/.test(q), false);
    const clause = eventSearchOrFilter(q, { clientIds: [], venueIds: [] });
    assert.equal(clause.split(",").length, 1);
    assert.equal(eventNumberFromSearch("1 or 1"), null);
  });

  it("client candidate filter is a superset of the exact full-name rule", () => {
    // Every substring of "first last" puts its first word inside first or last name.
    const client = { first_name: "Sarah", last_name: "Altman", email: null };
    for (const q of ["sarah", "rah alt", "h a", "altman", "sarah altman"]) {
      assert.equal(clientMatchesSearch(client, q), true, q);
      const first = q.split(" ")[0];
      assert.ok(
        client.first_name.toLowerCase().includes(first) || client.last_name.toLowerCase().includes(first),
        q,
      );
    }
    assert.equal(
      clientCandidateOrFilter("rah alt"),
      "first_name.ilike.%rah%,last_name.ilike.%rah%,email.ilike.%rah alt%",
    );
  });
});
