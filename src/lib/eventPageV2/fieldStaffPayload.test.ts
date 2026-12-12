import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildFieldStaffV2Payload,
  gateFieldStaffClients,
  gateFieldStaffCrew,
  payloadHasRestrictedFieldStaffData,
  stripMoneyFields,
  type FieldStaffLoaderData,
} from "./fieldStaffPayload.ts";

describe("field staff v2 payload gating", () => {
  it("keeps first name + day-of contact and drops last name / address / org", () => {
    const gated = gateFieldStaffClients([
      {
        id: "ec1",
        role: "Bride",
        is_primary: true,
        client: {
          id: "c1",
          first_name: "Jane",
          last_name: "Doe",
          cell_phone: "973-479-9068",
          email: "jane@example.com",
          organization: "Secret Corp",
          mailing_address: "1 Main St",
        },
      },
    ]);
    assert.deepEqual(gated, [
      {
        id: "ec1",
        role: "Bride",
        is_primary: true,
        first_name: "Jane",
        cell_phone: "973-479-9068",
        email: "jane@example.com",
        event_address: null,
      },
    ]);
    assert.equal(payloadHasRestrictedFieldStaffData(gated), false);
  });

  it("shows stage names and only the viewer's own wage", () => {
    const gated = gateFieldStaffCrew(
      [
        {
          id: "s1",
          employee_id: "e1",
          role: "DJ",
          first_name: "Dimitri",
          last_name: "Fontenelle",
          stage_name: "DJ Atomic",
          start_time: "16:00",
          end_time: "22:00",
          notes: "Bring lasers",
          flat_wage: 500,
          hourly_rate_override: null,
          pay_type: "flat",
        },
        {
          id: "s2",
          employee_id: "e2",
          role: "Photo Booth",
          first_name: "Alex",
          last_name: "Other",
          stage_name: null,
          start_time: "17:00",
          end_time: "23:00",
          notes: "secret",
          flat_wage: 200,
          hourly_rate_override: 25,
          pay_type: "hourly",
        },
      ],
      "e1",
    );
    assert.equal(gated[0].display_name, "DJ Atomic");
    assert.equal(gated[0].own_flat_wage, 500);
    assert.equal(gated[0].notes, "Bring lasers");
    assert.equal(gated[1].display_name, "Alex Other");
    assert.equal(gated[1].own_flat_wage, null);
    assert.equal(gated[1].own_hourly_rate, null);
    assert.equal(gated[1].notes, null);
    assert.equal(payloadHasRestrictedFieldStaffData(gated), false);
  });

  it("flags raw money and full client PII still on a payload", () => {
    assert.equal(payloadHasRestrictedFieldStaffData({ flat_wage: 100 }), true);
    assert.equal(payloadHasRestrictedFieldStaffData({ last_name: "Doe" }), true);
    assert.equal(payloadHasRestrictedFieldStaffData({ amount: 50 }), true);
    assert.equal(payloadHasRestrictedFieldStaffData({ own_flat_wage: 100 }), false);
  });

  it("stripMoneyFields removes known money keys", () => {
    assert.deepEqual(stripMoneyFields({ id: "1", flat_wage: 9, name: "x" }), { id: "1", name: "x" });
  });
});

function loaderData(over: Partial<FieldStaffLoaderData["event"]> = {}): FieldStaffLoaderData {
  return {
    event: {
      name: "Smith Wedding",
      event_number: 42,
      event_date: "2026-06-01",
      setup_time: "15:00",
      start_time: "18:00",
      end_time: "23:00",
      guest_count: 150,
      demo_mode: false,
      internal_notes: "Side door load-in",
      use_client_address: false,
      planning_seeded: true,
      custom_fields: { vibo_link: "https://vibo.example/x", join_link: "https://app.example/join/SECRET" },
      package_description_override: null,
      status: { name: "Booked", color: "#000", text_color: "#fff" },
      client: null,
      venue: {
        id: "v1",
        name: "Villa Toscana",
        address: "1 Villa Way",
        city: "Miami",
        state: "FL",
        zip: "33101",
        load_in_details: "Dock B",
        driving_notes: null,
        notes: null,
        contact_name: "Maria",
        phone: "3055550100",
        // extra keys a future view column might add must not pass through
        ...({ travel_fee: 250, setup_fee: 100 } as object),
      } as FieldStaffLoaderData["event"]["venue"],
      venue_room: { name: "Ballroom" },
      event_type: { name: "Wedding" },
      package: { name: "The Xperience", description: "<p>DJ + MC</p>", included_hours: 5, ...({ price: 2450 } as object) },
      ...({ total_price: 4550, balance_due: 1200, deposit_value: 500 } as object),
      ...over,
    },
    clients: [
      {
        id: "ec1",
        role: "Bride",
        is_primary: true,
        client: {
          id: "c1",
          first_name: "Jane",
          last_name: "Smith",
          cell_phone: "9734799068",
          email: "jane@example.com",
          organization: "Smith LLC",
          mailing_address: "9 Home St",
        },
      },
    ],
    staff: [
      {
        id: "s1", employee_id: "me", role: "DJ", first_name: "Dee", last_name: "Jay", stage_name: null,
        start_time: null, end_time: null, notes: "my note", flat_wage: 400, hourly_rate_override: null, pay_type: "flat",
      },
      {
        id: "s2", employee_id: "other", role: "Uplighting", first_name: "Oth", last_name: "Er", stage_name: null,
        start_time: null, end_time: null, notes: "their note", flat_wage: 300, hourly_rate_override: 30, pay_type: "hourly",
      },
    ],
    addons: [{ id: "a1", name: "LED Dance Floor", description: "<b>20x20</b>", quantity: 1, ...({ price: 2100 } as object) }],
    vendors: [{ id: "vn1", role: "Photographer", notes: null, vendor: { company_name: "Snap Co", category: "Photo" } }],
    equipment: [
      { id: "eq1", quantity: 1, notes: null, packed: false, item: null, system: { name: "Case A", qr_code: "XS-1" }, ...({ replacement_cost: 900 } as object) },
    ],
    notes: [
      { id: "n1", body: "Couple wants sparklers", kind: null, created_at: "2026-05-01T00:00:00Z" },
      { id: "n2", body: "Park in back", kind: "logistics", created_at: "2026-05-02T00:00:00Z" },
    ],
    files: [{ id: "f1", name: "Timeline.pdf", url: "https://signed", created_at: "2026-05-03T00:00:00Z" }],
    planner: null,
  };
}

describe("field staff v2 payload builder (what actually reaches the page)", () => {
  const strip = (h: string | null | undefined) => (h ?? "").replace(/<[^>]+>/g, "");

  it("carries no money, other staff pay, client PII, or app join links", () => {
    const payload = buildFieldStaffV2Payload(loaderData(), "me", strip);
    assert.equal(payloadHasRestrictedFieldStaffData(payload), false);
    const json = JSON.stringify(payload);
    for (const banned of ["2450", "4550", "1200", "2100", "travel_fee", "setup_fee", "replacement_cost", "300", "Smith LLC", "9 Home St", "SECRET", "join", "their note"]) {
      assert.ok(!json.includes(banned), `payload leaked ${banned}`);
    }
    assert.ok(!json.includes('"last_name"'));
  });

  it("keeps the viewer's own wage and the day-of essentials", () => {
    const payload = buildFieldStaffV2Payload(loaderData(), "me", strip);
    assert.equal(payload.mine.length, 1);
    assert.equal(payload.mine[0].own_flat_wage, 400);
    assert.equal(payload.crew.find((c) => c.employee_id === "other")?.own_hourly_rate, null);
    assert.equal(payload.clients[0].first_name, "Jane");
    assert.equal(payload.clients[0].cell_phone, "9734799068");
    assert.equal(payload.event.venue?.contact_name, "Maria");
    assert.equal(payload.event.package_description, "DJ + MC");
    assert.equal(payload.addons[0].description, "20x20");
    assert.deepEqual(payload.notes.map((n) => n.id), ["n1"]);
    assert.deepEqual(payload.logisticsNotes.map((n) => n.id), ["n2"]);
    assert.equal(payload.timelineFiles.length, 1);
    assert.equal(payload.gear[0].label, "Case A");
    assert.equal(payload.event.vibo_link, null, "Vibo link only shows when the XOS planner is not seeded");
  });

  it("shows the client address only when the event is at the client's address", () => {
    assert.equal(buildFieldStaffV2Payload(loaderData(), "me").clients[0].event_address, null);
    const atHome = buildFieldStaffV2Payload(loaderData({ use_client_address: true }), "me");
    assert.equal(atHome.clients[0].event_address, "9 Home St");
  });

  it("a viewer with no employee row sees nobody's wage", () => {
    const payload = buildFieldStaffV2Payload(loaderData(), null);
    assert.equal(payload.mine.length, 0);
    assert.ok(payload.crew.every((c) => c.own_flat_wage == null && c.own_hourly_rate == null));
  });
});
