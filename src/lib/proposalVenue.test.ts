import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clientVenueEventPatch,
  oneTimeVenueInsert,
  overlayClientVenue,
  planProposalVenueWrite,
  proposalConfirmGate,
} from "./proposalVenue.ts";

describe("planProposalVenueWrite (audit B1)", () => {
  const submitted = {
    name: "Villa Toscana Miami — Ballroom B",
    address: "123 Palm Ave",
    city: "Miami",
    state: "FL",
    zip: "33101",
    lat: 25.7,
    lng: -80.2,
    google_place_id: "ChIJabc",
  };

  it("never plans an update against an existing shared venue id", () => {
    const plan = planProposalVenueWrite({
      eventVenueId: "venue-villa-toscana",
      submitted,
    });
    assert.equal(plan.kind, "store_on_event");
    if (plan.kind === "store_on_event") {
      assert.equal(plan.fields.name, submitted.name);
      assert.equal(plan.fields.address, submitted.address);
    }
    // Explicit: no update_directory / venues.update path exists on the union.
    assert.notEqual((plan as { kind: string }).kind, "update_directory");
  });

  it("creates a one-time venue only when the event has none", () => {
    const plan = planProposalVenueWrite({ eventVenueId: null, submitted });
    assert.equal(plan.kind, "create_one_time");
    if (plan.kind === "create_one_time") {
      const row = oneTimeVenueInsert(plan.venue);
      assert.equal(row.is_one_time, true);
      assert.equal(row.name, submitted.name);
      assert.equal(row.google_place_id, submitted.google_place_id);
    }
  });

  it("stores couple fields on the event columns (shared directory untouched)", () => {
    const plan = planProposalVenueWrite({
      eventVenueId: "shared-venue",
      submitted: { ...submitted, name: "Corrected Name" },
    });
    assert.equal(plan.kind, "store_on_event");
    if (plan.kind === "store_on_event") {
      const patch = clientVenueEventPatch(plan.fields);
      assert.equal(patch.client_venue_name, "Corrected Name");
      assert.equal(patch.client_venue_address, submitted.address);
      assert.ok(!("name" in patch)); // not a venues row shape
    }
  });

  it("does nothing when no venue fields were submitted", () => {
    assert.equal(planProposalVenueWrite({ eventVenueId: "v1", submitted: null }).kind, "none");
  });
});

describe("proposalConfirmGate — validate before writes", () => {
  it("rejects an unpriced payment journey before any mutations", () => {
    const gate = proposalConfirmGate({
      eventFound: true,
      alreadySigned: false,
      takesPayment: true,
      total: 0,
    });
    assert.deepEqual(gate, { ok: false, reason: "unpriced" });
  });

  it("rejects an already-signed proposal (save action guard)", () => {
    const gate = proposalConfirmGate({
      eventFound: true,
      alreadySigned: true,
      takesPayment: true,
      total: 4500,
    });
    assert.deepEqual(gate, { ok: false, reason: "signed" });
  });

  it("allows a priced, unsigned payment journey", () => {
    assert.deepEqual(
      proposalConfirmGate({
        eventFound: true,
        alreadySigned: false,
        takesPayment: true,
        total: 4500,
      }),
      { ok: true },
    );
  });

  it("allows a $0 total on no-payment / venue-partner journeys", () => {
    assert.deepEqual(
      proposalConfirmGate({
        eventFound: true,
        alreadySigned: false,
        takesPayment: false,
        total: 0,
      }),
      { ok: true },
    );
  });
});

describe("overlayClientVenue", () => {
  it("keeps directory setup_fee while preferring couple name/address", () => {
    const overlaid = overlayClientVenue(
      { name: "Villa Toscana Miami", address: "Old Rd", city: "Miami", state: "FL", setup_fee: 200 },
      {
        client_venue_name: "Villa Toscana — Corrected",
        client_venue_address: "New Rd",
        client_venue_city: null,
        client_venue_state: null,
      },
    );
    assert.equal(overlaid?.name, "Villa Toscana — Corrected");
    assert.equal(overlaid?.address, "New Rd");
    assert.equal(overlaid?.setup_fee, 200);
    assert.equal(overlaid?.city, "Miami");
  });
});

describe("two weddings share a venue — editing one leaves the directory plan alone", () => {
  it("both events with the same venue_id only plan store_on_event", () => {
    const sharedId = "villa-toscana-miami";
    const a = planProposalVenueWrite({
      eventVenueId: sharedId,
      submitted: {
        name: "Wedding A correction",
        address: "A",
        city: null,
        state: null,
        zip: null,
        lat: null,
        lng: null,
        google_place_id: null,
      },
    });
    const b = planProposalVenueWrite({
      eventVenueId: sharedId,
      submitted: {
        name: "Wedding B correction",
        address: "B",
        city: null,
        state: null,
        zip: null,
        lat: null,
        lng: null,
        google_place_id: null,
      },
    });
    assert.equal(a.kind, "store_on_event");
    assert.equal(b.kind, "store_on_event");
  });
});
