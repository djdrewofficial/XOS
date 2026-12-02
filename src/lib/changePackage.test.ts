import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { changeEventPackage } from "./changePackage.ts";

const EVENT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OLD_PKG = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const NEW_PKG = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const ADDON_ROW = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const ADDON_CATALOG = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";

type RpcArgs = Record<string, unknown>;

function makeClient(opts: {
  eventPackageId?: string | null;
  onRpc?: (args: RpcArgs) => void;
  paymentsTouched?: { value: boolean };
}) {
  const eventPackageId = opts.eventPackageId === undefined ? OLD_PKG : opts.eventPackageId;

  function result(data: unknown) {
    const api = {
      data,
      error: null,
      single: async () => ({ data, error: null }),
      maybeSingle: async () => ({ data, error: null }),
      eq: () => api,
      in: () => api,
      is: () => api,
      lte: () => api,
      gte: () => api,
      order: () => api,
      limit: () => api,
      then: (resolve: (v: { data: unknown; error: null }) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve, reject),
    };
    return api;
  }

  return {
    from(table: string) {
      if (table === "events") {
        return {
          select: () =>
            result({
              id: EVENT_ID,
              event_date: "2026-06-12",
              package_id: eventPackageId,
              package_price_override: 2450,
              package_price_locked: 2450,
              deposit_value: 500,
              overtime_fee: 0,
              travel_fee: 0,
              discount1_amount: 0,
              discount2_amount: 0,
              venue_id: null,
              package: {
                id: OLD_PKG,
                name: "The Xperience",
                default_price: 2450,
                weekday_prices: null,
              },
            }),
          update: () => {
            throw new Error("events.update should go through the RPC");
          },
        };
      }
      if (table === "packages") {
        return {
          select: () =>
            result({
              id: NEW_PKG,
              name: "The Signature",
              default_price: 3200,
              weekday_prices: null,
              deposit_value: 500,
              deposit_pct: null,
            }),
        };
      }
      if (table === "event_addons") {
        return {
          select: () =>
            result([
              {
                id: ADDON_ROW,
                addon_id: ADDON_CATALOG,
                quantity: 1,
                price_override: null,
                price_locked: 200,
                addon: { id: ADDON_CATALOG, name: "Uplighting", default_price: 200 },
              },
            ]),
          delete: () => {
            throw new Error("event_addons.delete should go through the RPC");
          },
        };
      }
      if (table === "event_equipment") {
        return {
          select: () => result([]),
          delete: () => {
            throw new Error("event_equipment.delete should go through the RPC");
          },
        };
      }
      if (table === "package_addon_defaults") {
        return {
          select: () => ({
            eq: (_c: string, pkgId: string) =>
              result(
                pkgId === OLD_PKG || pkgId === NEW_PKG
                  ? [{ addon_id: ADDON_CATALOG, quantity: 1 }]
                  : [],
              ),
          }),
        };
      }
      if (table === "package_equipment_defaults") {
        return { select: () => ({ eq: () => result([]) }) };
      }
      if (table === "payments") {
        return {
          select: () => ({
            eq: () => ({
              is: () => result([{ amount: 500, status: "approved" }]),
            }),
          }),
          update: () => {
            if (opts.paymentsTouched) opts.paymentsTouched.value = true;
            return { eq: () => Promise.resolve({ error: null }) };
          },
          delete: () => {
            if (opts.paymentsTouched) opts.paymentsTouched.value = true;
            return { eq: () => Promise.resolve({ error: null }) };
          },
        };
      }
      if (table === "documents") {
        return { select: () => ({ eq: () => result([]) }) };
      }
      if (table === "package_date_prices") {
        return {
          select: () => ({
            eq: () => ({
              lte: () => ({
                gte: () => ({
                  order: () => result([]),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "addons") {
        return {
          select: () => ({
            in: () => result([{ id: ADDON_CATALOG, default_price: 200 }]),
          }),
        };
      }
      if (table === "event_logs") {
        return {
          insert: () => {
            throw new Error("event_logs.insert should go through the RPC");
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    async rpc(name: string, args: RpcArgs) {
      assert.equal(name, "change_event_package");
      opts.onRpc?.(args);
      return {
        data: {
          ok: true,
          old_package_name: "The Xperience",
          old_price: 2450,
          new_package_name: "The Signature",
          new_price: 3200,
          added_addon_ids: [],
        },
        error: null,
      };
    },
  };
}

describe("changeEventPackage", () => {
  it("calls the atomic RPC with confirmed removals and does not touch payments", async () => {
    let rpcArgs: RpcArgs | null = null;
    const touched = { value: false };
    const client = makeClient({
      onRpc: (args) => {
        rpcArgs = args;
      },
      paymentsTouched: touched,
    });

    const result = await changeEventPackage(client as never, {
      eventId: EVENT_ID,
      newPackageId: NEW_PKG,
      removeEventAddonIds: [ADDON_ROW],
      removeEventEquipmentIds: [],
      actor: "Drew",
    });

    assert.equal(result.ok, true);
    assert.equal(result.newPackageName, "The Signature");
    assert.deepEqual(rpcArgs!.p_remove_event_addon_ids, [ADDON_ROW]);
    assert.equal(rpcArgs!.p_new_package_id, NEW_PKG);
    assert.equal(rpcArgs!.p_custom_price, null);
    assert.equal(rpcArgs!.p_skip_deposit, true);
    assert.match(String(rpcArgs!.p_log_action), /The Xperience/);
    assert.match(String(rpcArgs!.p_log_action), /Uplighting/);
    assert.equal(touched.value, false);
  });

  it("rejects changing to the same package", async () => {
    const client = makeClient({ eventPackageId: OLD_PKG });
    await assert.rejects(
      () =>
        changeEventPackage(client as never, {
          eventId: EVENT_ID,
          newPackageId: OLD_PKG,
          removeEventAddonIds: [],
          removeEventEquipmentIds: [],
        }),
      /already on this event/,
    );
  });
});
