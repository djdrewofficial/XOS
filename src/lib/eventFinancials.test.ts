import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogOvertimeHourly,
  effectiveOvertimeHourly,
  overtimeFromPackageSnapshot,
  updateEventFinancialsRecord,
} from "./eventFinancials.ts";

describe("effectiveOvertimeHourly", () => {
  it("uses the event override when set", () => {
    assert.equal(effectiveOvertimeHourly(275, 250), 275);
    assert.equal(effectiveOvertimeHourly(0, 250), 0);
    assert.equal(effectiveOvertimeHourly("180.5", 250), 180.5);
  });

  it("falls back to the catalog rate when the event override is null/undefined/blank", () => {
    assert.equal(effectiveOvertimeHourly(null, 250), 250);
    assert.equal(effectiveOvertimeHourly(undefined, 366), 366);
    assert.equal(effectiveOvertimeHourly("", 550), 550);
    assert.equal(effectiveOvertimeHourly(null, "125"), 125);
  });

  it("returns 0 when neither override nor catalog rate is set", () => {
    assert.equal(effectiveOvertimeHourly(null, null), 0);
    assert.equal(effectiveOvertimeHourly(undefined, undefined), 0);
    assert.equal(effectiveOvertimeHourly(null, "nope"), 0);
  });
});

describe("catalogOvertimeHourly", () => {
  it("prefers the pinned version snapshot over the live package rate", () => {
    assert.equal(catalogOvertimeHourly(250, 350), 250);
    assert.equal(catalogOvertimeHourly(0, 350), 0);
    assert.equal(catalogOvertimeHourly(null, 350), 350);
    assert.equal(catalogOvertimeHourly(undefined, null), 0);
  });
});

describe("overtimeFromPackageSnapshot", () => {
  it("reads overtime_hourly from a version snapshot", () => {
    assert.equal(overtimeFromPackageSnapshot({ overtime_hourly: 250 }), 250);
    assert.equal(overtimeFromPackageSnapshot({ overtime_hourly: "350.00" }), 350);
    assert.equal(overtimeFromPackageSnapshot({}), null);
    assert.equal(overtimeFromPackageSnapshot(null), null);
  });
});

type Patch = Record<string, unknown>;

function fakeSupabase(opts: {
  packageId?: string | null;
  depositValue?: number;
  onUpdate?: (patch: Patch) => void;
  onApplyPackage?: (args: { packageId: string; manualOverride: boolean; skipDeposit?: boolean }) => void;
  payments?: { status: string }[];
}) {
  const eventId = "11111111-1111-1111-1111-111111111111";
  const pkgId = opts.packageId ?? "22222222-2222-2222-2222-222222222222";
  const client = {
    from(table: string) {
      if (table === "events") {
        return {
          select() {
            return {
              eq() {
                return {
                  async single() {
                    return {
                      data: {
                        package_id: pkgId,
                        event_date: "2026-06-01",
                        venue_id: null,
                        deposit_value: opts.depositValue ?? 500,
                      },
                      error: null,
                    };
                  },
                };
              },
            };
          },
          update(patch: Patch) {
            return {
              eq(col: string, id: string) {
                assert.equal(col, "id");
                assert.equal(id, eventId);
                opts.onUpdate?.(patch);
                return Promise.resolve({ error: null });
              },
            };
          },
        };
      }
      if (table === "packages") {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    return { data: { default_price: 2450, deposit_value: 500, deposit_pct: null, weekday_prices: null }, error: null };
                  },
                  async single() {
                    return { data: { default_price: 2450, deposit_value: 500, deposit_pct: null, weekday_prices: null }, error: null };
                  },
                };
              },
            };
          },
        };
      }
      if (table === "event_addons") {
        return {
          select() {
            return {
              eq() {
                return Promise.resolve({ data: [], error: null });
              },
            };
          },
        };
      }
      if (table === "payments") {
        return {
          select() {
            return {
              eq() {
                return {
                  is() {
                    return Promise.resolve({ data: opts.payments ?? [], error: null });
                  },
                };
              },
            };
          },
        };
      }
      if (table === "package_date_prices") {
        return {
          select() {
            return {
              eq() {
                return {
                  lte() {
                    return {
                      gte() {
                        return {
                          order() {
                            return Promise.resolve({ data: [], error: null });
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      }
      if (table === "package_addon_defaults" || table === "package_equipment_defaults") {
        return {
          select() {
            return {
              eq() {
                return Promise.resolve({ data: [], error: null });
              },
            };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { client: client as never, eventId, pkgId };
}

describe("updateEventFinancialsRecord overtime_hourly", () => {
  const base = {
    packageId: "22222222-2222-2222-2222-222222222222",
    packagePriceOverride: null as number | null,
    overrideSubmitted: false,
    deposit: 500,
    overtime: 0,
    travel: 0,
    discount1: 0,
    discount2: 0,
  };

  it("writes overtime_hourly when provided as a number", async () => {
    let patch: Patch | null = null;
    const { client, eventId } = fakeSupabase({ onUpdate: (p) => { patch = p; } });
    await updateEventFinancialsRecord(client, eventId, {
      ...base,
      overtimeHourlyProvided: true,
      overtimeHourly: 300,
    });
    assert.equal(patch!.overtime_hourly, 300);
  });

  it("clears overtime_hourly when provided as null", async () => {
    let patch: Patch | null = null;
    const { client, eventId } = fakeSupabase({ onUpdate: (p) => { patch = p; } });
    await updateEventFinancialsRecord(client, eventId, {
      ...base,
      overtimeHourlyProvided: true,
      overtimeHourly: null,
    });
    assert.equal(patch!.overtime_hourly, null);
  });

  it("leaves overtime_hourly unchanged when not provided", async () => {
    let patch: Patch | null = null;
    const { client, eventId } = fakeSupabase({ onUpdate: (p) => { patch = p; } });
    await updateEventFinancialsRecord(client, eventId, base);
    assert.equal("overtime_hourly" in patch!, false);
  });
});

describe("updateEventFinancialsRecord package change", () => {
  const oldPkg = "22222222-2222-2222-2222-222222222222";
  const newPkg = "33333333-3333-3333-3333-333333333333";

  it("clears package_price_override and description when package changes without a new custom price", async () => {
    const patches: Patch[] = [];
    const { client, eventId } = fakeSupabase({
      packageId: oldPkg,
      onUpdate: (p) => patches.push({ ...p }),
    });
    await updateEventFinancialsRecord(client, eventId, {
      packageId: newPkg,
      packagePriceOverride: 2450, // stale pre-filled old price — not submitted
      overrideSubmitted: false,
      deposit: 500,
      overtime: 0,
      travel: 0,
      discount1: 0,
      discount2: 0,
    });
    const main = patches[0];
    assert.equal(main.package_id, newPkg);
    assert.equal(main.package_price_override, null);
    assert.equal(main.package_description_override, null);
  });

  it("keeps an explicitly submitted custom price on package change", async () => {
    const patches: Patch[] = [];
    const { client, eventId } = fakeSupabase({
      packageId: oldPkg,
      onUpdate: (p) => patches.push({ ...p }),
    });
    await updateEventFinancialsRecord(client, eventId, {
      packageId: newPkg,
      packagePriceOverride: 3500,
      overrideSubmitted: true,
      deposit: 500,
      overtime: 0,
      travel: 0,
      discount1: 0,
      discount2: 0,
    });
    assert.equal(patches[0].package_price_override, 3500);
    assert.equal(patches[0].package_description_override, null);
  });

  it("does not touch payment rows when the package changes", async () => {
    let paymentsTouched = false;
    const eventId = "11111111-1111-1111-1111-111111111111";
    const base = fakeSupabase({ packageId: oldPkg, payments: [{ status: "approved" }] });
    const client = {
      from(table: string) {
        if (table === "payments") {
          return {
            select() {
              return {
                eq() {
                  return {
                    is() {
                      return Promise.resolve({ data: [{ status: "approved" }], error: null });
                    },
                    update() {
                      paymentsTouched = true;
                      return { eq: () => Promise.resolve({ error: null }) };
                    },
                    delete() {
                      paymentsTouched = true;
                      return { eq: () => Promise.resolve({ error: null }) };
                    },
                  };
                },
              };
            },
            update() {
              paymentsTouched = true;
              return { eq: () => Promise.resolve({ error: null }) };
            },
            delete() {
              paymentsTouched = true;
              return { eq: () => Promise.resolve({ error: null }) };
            },
          };
        }
        return (base.client as { from: (t: string) => unknown }).from(table);
      },
    };
    await updateEventFinancialsRecord(client as never, eventId, {
      packageId: newPkg,
      packagePriceOverride: null,
      overrideSubmitted: false,
      deposit: 500,
      overtime: 0,
      travel: 0,
      discount1: 0,
      discount2: 0,
    });
    assert.equal(paymentsTouched, false);
  });
});
