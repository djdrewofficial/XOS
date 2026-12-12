import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  gateFieldStaffClients,
  gateFieldStaffCrew,
  payloadHasRestrictedFieldStaffData,
  stripMoneyFields,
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
