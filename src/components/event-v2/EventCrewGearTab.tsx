"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import AssignStaffForm from "@/components/AssignStaffForm";
import SaveButton from "@/components/SaveButton";
import CrewStatusLine from "@/components/event-v2/CrewStatusLine";
import CrewStaffDrawer, { type DrawerStaff } from "@/components/event-v2/CrewStaffDrawer";
import AssignCasePicker from "@/components/event-v2/AssignCasePicker";
import {
  addManualGearRequirement,
  setRequirementVenueProvides,
  scanCaseAction,
  removeGearRequirement,
} from "@/app/(app)/events/gearActions";
import { addLogisticsNote, removeEventEquipment, toggleEquipmentPacked, markEquipment } from "@/app/(app)/events/actions";
import { displayStaffName, type FreeStaffCandidate } from "@/lib/crewGear/freeStaff";
import { groupCrewByServiceBox, type CrewStaffRow, type PackageItemNeed } from "@/lib/crewGear/groupCrew";
import { needVsAssigned } from "@/lib/crewGear/requirements";
import { buildCasePickerRows, type CaseOnDate } from "@/lib/crewGear/availability";
import { isGearCaseOverdue } from "@/lib/crewGear/overdue";
import type { ServiceCategory } from "@/lib/serviceBoxes/types";
import type { Employee } from "@/lib/types";
import type { PunchRow } from "@/components/AdminPunchPanel";
import EntityPicker from "@/components/EntityPicker";
import { addEventVendor, removeEventVendor } from "@/app/(app)/events/actions";

type GearType = {
  id: string;
  name: string;
  unit: string;
  service_category_id: string | null;
};

type Requirement = {
  id: string;
  gear_type_id: string;
  quantity: number;
  service_category_id: string | null;
  source: string;
  venue_provides: boolean;
};

type EquipRow = {
  id: string;
  quantity: number;
  notes: string | null;
  packed: boolean;
  checked_out_at: string | null;
  checked_in_at: string | null;
  requirement_id: string | null;
  system_id: string | null;
  item: { id: string; name: string; category: string | null; qr_code?: string } | null;
  system: {
    id: string;
    name: string;
    qr_code?: string;
    gear_type_id?: string | null;
    contents_qty?: number | null;
  } | null;
};

type VendorRow = {
  id: string;
  role: string;
  notes: string | null;
  vendor: { id: string; company_name: string; category: string | null } | null;
};

type LogisticsNote = {
  id: string;
  body: string;
  created_at: string;
  author_name?: string | null;
};

export default function EventCrewGearTab({
  eventId,
  eventDate,
  categories,
  staff,
  employees,
  freeStaff,
  packageItems,
  gearTypes,
  requirements,
  equipment,
  systemsForPicker,
  casesOnDate,
  checkoutFlags,
  vendors,
  logisticsNotes,
  venueBlock,
  punchesByStaff,
  canEditPunches,
  canViewWages,
  canOverrideCases,
  shortages,
  overdueOnEvent,
  gearReady,
  equipmentChecklist,
}: {
  eventId: string;
  eventDate: string | null;
  categories: ServiceCategory[];
  staff: CrewStaffRow[];
  employees: Employee[];
  freeStaff: FreeStaffCandidate[];
  packageItems: PackageItemNeed[];
  gearTypes: GearType[];
  requirements: Requirement[];
  equipment: EquipRow[];
  systemsForPicker: Array<{
    id: string;
    name: string;
    qr_code?: string | null;
    gear_type_id?: string | null;
    contents_qty?: number | null;
    status?: string | null;
    is_active?: boolean;
  }>;
  casesOnDate: CaseOnDate[];
  checkoutFlags: Array<{ system_id: string; notCheckedIn: boolean; overdue: boolean }>;
  vendors: VendorRow[];
  logisticsNotes: LogisticsNote[];
  venueBlock: React.ReactNode;
  punchesByStaff: Record<string, PunchRow[]>;
  canEditPunches: boolean;
  canViewWages: boolean;
  canOverrideCases: boolean;
  shortages: Array<{ name: string; short_by: number; needed: number; capacity: number }>;
  overdueOnEvent: Array<{ name: string }>;
  /** False until migration 00264 is applied: crew still works, gear UI shows a setup note. */
  gearReady: boolean;
  /** Classic checklist (loose items, assign any item/system, per-row notes). */
  equipmentChecklist: React.ReactNode;
}) {
  const [drawerStaff, setDrawerStaff] = useState<DrawerStaff | null>(null);
  const [venuePending, startVenue] = useTransition();
  const [gearErr, setGearErr] = useState<string | null>(null);
  const [picker, setPicker] = useState<{
    requirementId: string;
    gearTypeId: string;
    gearTypeName: string;
  } | null>(null);

  const namesByType = useMemo(
    () => new Map(gearTypes.map((g) => [g.id, g.name])),
    [gearTypes],
  );
  const catByType = useMemo(
    () => new Map(gearTypes.map((g) => [g.id, g.service_category_id])),
    [gearTypes],
  );

  const assignedByType = useMemo(() => {
    const m = new Map<string, number>();
    for (const row of equipment) {
      const gt = row.system?.gear_type_id;
      if (!gt) continue;
      const qty = Math.max(1, Number(row.system?.contents_qty ?? 1));
      m.set(gt, (m.get(gt) ?? 0) + qty);
    }
    return m;
  }, [equipment]);

  const gearNeeds = useMemo(
    () =>
      needVsAssigned({
        requirements: requirements.map((r) => ({
          gear_type_id: r.gear_type_id,
          quantity: r.quantity,
          venue_provides: r.venue_provides,
          name: namesByType.get(r.gear_type_id),
        })),
        assignedByType,
        namesByType,
      }),
    [requirements, assignedByType, namesByType],
  );

  const boxes = useMemo(
    () =>
      groupCrewByServiceBox({
        categories,
        staff,
        packageItems,
        gearNeeds,
        gearServiceCategoryByType: catByType,
      }),
    [categories, staff, packageItems, gearNeeds, catByType],
  );

  const flagMap = useMemo(() => {
    const m = new Map<string, { notCheckedIn: boolean; overdue: boolean }>();
    for (const f of checkoutFlags) m.set(f.system_id, f);
    return m;
  }, [checkoutFlags]);

  const input =
    "rounded-md border border-zinc-300 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.04] px-3 py-2 text-sm focus:border-brand-light/70 focus:outline-none";

  const reqByType = useMemo(() => {
    const m = new Map<string, Requirement[]>();
    for (const r of requirements) {
      if (!m.has(r.gear_type_id)) m.set(r.gear_type_id, []);
      m.get(r.gear_type_id)!.push(r);
    }
    return m;
  }, [requirements]);

  return (
    <div className="space-y-5">
      {shortages.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-100">
          <div className="font-bold">Gear shortage on this date</div>
          <ul className="mt-1 list-inside list-disc text-xs">
            {shortages.map((s) => (
              <li key={s.name}>
                {s.name}: need {s.needed}, only {s.capacity} in active cases (short {s.short_by})
              </li>
            ))}
          </ul>
        </div>
      )}

      {overdueOnEvent.length > 0 && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-900 dark:text-red-100">
          <div className="font-bold">Overdue cases (not checked in by noon next day)</div>
          <p className="mt-1 text-xs">{overdueOnEvent.map((o) => o.name).join(", ")}</p>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(260px,320px)]">
        <div className="space-y-5 min-w-0">
          {boxes.length === 0 && (
            <div className="card p-5">
              <p className="text-sm text-zinc-500">No crew or gear needs yet. Assign staff below or add a gear need.</p>
            </div>
          )}

          {boxes.map((box) => (
            <section key={box.categoryId} className="card p-4 sm:p-5">
              <h2 className="card-title mb-3">{box.name}</h2>

              {box.roleWarnings.length > 0 && (
                <ul className="mb-3 space-y-1">
                  {box.roleWarnings.map((w) => (
                    <li
                      key={`${w.itemName}-${w.neededRole}`}
                      className="rounded-md bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-200"
                    >
                      {w.itemName}: {w.neededRole} not assigned
                    </li>
                  ))}
                </ul>
              )}

              <ul className="mb-4 divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {box.staff.map((s) => {
                  const name = displayStaffName(s.employee ?? {});
                  return (
                    <li key={s.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setDrawerStaff({
                              id: s.id,
                              role: s.role ?? "Staff",
                              pay_type: s.pay_type,
                              flat_wage: s.flat_wage,
                              hourly_rate_override: s.hourly_rate_override,
                              start_time: s.start_time ?? null,
                              end_time: s.end_time ?? null,
                              notes: s.notes ?? null,
                              portal_visible: s.portal_visible ?? false,
                              timesheet_status: s.timesheet_status,
                              timesheet_hours: s.timesheet_hours,
                              timesheet_amount: s.timesheet_amount,
                              employee: (s.employee as Employee | null) ?? null,
                            })
                          }
                          className="text-left text-sm font-bold text-zinc-900 hover:text-brand dark:text-white dark:hover:text-brand-lighter"
                        >
                          {name}
                          <span className="ml-2 text-xs font-normal text-zinc-500">{s.role}</span>
                        </button>
                        <div className="mt-1.5">
                          <CrewStatusLine
                            eventId={eventId}
                            staffId={s.id}
                            status={{
                              notified_at: s.notified_at,
                              confirmed_at: s.confirmed_at,
                              checked_in_at: s.checked_in_at,
                              checked_out_at: s.checked_out_at,
                              created_at: s.created_at,
                            }}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDrawerStaff({
                            id: s.id,
                            role: s.role ?? "Staff",
                            pay_type: s.pay_type,
                            flat_wage: s.flat_wage,
                            hourly_rate_override: s.hourly_rate_override,
                            start_time: s.start_time ?? null,
                            end_time: s.end_time ?? null,
                            notes: s.notes ?? null,
                            portal_visible: s.portal_visible ?? false,
                            timesheet_status: s.timesheet_status,
                            timesheet_hours: s.timesheet_hours,
                            timesheet_amount: s.timesheet_amount,
                            employee: (s.employee as Employee | null) ?? null,
                          })
                        }
                        className="self-start rounded-lg bg-black/[0.05] px-2.5 py-1 text-[11px] font-semibold text-zinc-700 dark:bg-white/[0.07] dark:text-zinc-300"
                      >
                        Edit
                      </button>
                    </li>
                  );
                })}
              </ul>

              {box.gearNeeds.length > 0 && (
                <div className="space-y-2 border-t border-zinc-100 pt-3 dark:border-white/[0.06]">
                  <h3 className="label-xs mb-1">Gear</h3>
                  {gearErr && <p className="text-[11px] text-red-600">{gearErr}</p>}
                  {box.gearNeeds.map((need) => {
                    const reqs = reqByType.get(need.gear_type_id) ?? [];
                    const primary = reqs[0];
                    return (
                      <div
                        key={need.gear_type_id}
                        className={`flex flex-col gap-2 rounded-lg px-3 py-2 sm:flex-row sm:items-center sm:justify-between ${
                          need.covered
                            ? "bg-emerald-500/10"
                            : "bg-black/[0.03] dark:bg-white/[0.04]"
                        }`}
                      >
                        <div className="text-sm">
                          <span className="font-semibold text-zinc-900 dark:text-white">{need.name}</span>
                          <span className="ml-2 text-xs text-zinc-500">
                            {need.needed} needed, {need.assigned} assigned
                            {need.venue_provides ? " · venue provides" : ""}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {primary && (
                            <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                              <input
                                type="checkbox"
                                checked={primary.venue_provides}
                                disabled={venuePending}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setGearErr(null);
                                  startVenue(async () => {
                                    try {
                                      await setRequirementVenueProvides(eventId, primary.id, next);
                                    } catch (err) {
                                      setGearErr(err instanceof Error ? err.message : "Could not update.");
                                    }
                                  });
                                }}
                                className="size-3.5 accent-brand-light"
                              />
                              Venue provides
                            </label>
                          )}
                          {primary && !need.venue_provides && (
                            <button
                              type="button"
                              className="rounded-lg bg-brand/15 px-2.5 py-1 text-[11px] font-semibold text-brand dark:text-brand-lighter"
                              onClick={() =>
                                setPicker({
                                  requirementId: primary.id,
                                  gearTypeId: need.gear_type_id,
                                  gearTypeName: need.name,
                                })
                              }
                            >
                              Assign case
                            </button>
                          )}
                          {primary?.source === "manual" && (
                            <form action={removeGearRequirement.bind(null, eventId, primary.id)}>
                              <button className="text-[11px] font-semibold text-red-600 hover:underline">Remove</button>
                            </form>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ))}

          <div className="card p-5">
            <h2 className="card-title">Assign staff</h2>
            <AssignStaffForm eventId={eventId} employees={employees} inputClass={input} showPay={canViewWages} confirmSend />
          </div>

          {!gearReady && (
            <div className="card border-amber-500/40 p-5">
              <h2 className="card-title">One-time setup needed</h2>
              <p className="text-sm text-zinc-500">
                Gear by case needs migration <code>00264_gear_by_case.sql</code>. Crew works as normal; classic
                equipment is still on the event.
              </p>
            </div>
          )}

          {gearReady && (
          <div className="card p-5">
            <h2 className="card-title">Add gear need</h2>
            <form action={addManualGearRequirement.bind(null, eventId)} className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <label className="label-xs">Gear type</label>
                <select name="gear_type_id" required className="input w-full">
                  <option value="">Select…</option>
                  {gearTypes.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-20">
                <label className="label-xs">Qty</label>
                <input type="number" name="quantity" defaultValue={1} min={1} className="input w-full" />
              </div>
              <SaveButton savedLabel="Added">Add</SaveButton>
            </form>
          </div>
          )}

          {gearReady && (
          <div className="card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="card-title mb-0">Cases on this event</h2>
              <Link href="/equipment/board" className="text-xs font-semibold text-brand hover:underline dark:text-brand-lighter">
                Gear board →
              </Link>
            </div>
            <form action={scanCaseAction.bind(null, eventId)} className="mb-4 flex flex-wrap items-end gap-2">
              <div className="min-w-36 flex-1">
                <label className="label-xs">Scan case QR</label>
                <input name="qr_code" placeholder="XS-…" className="input w-full" required />
              </div>
              <div>
                <label className="label-xs">Action</label>
                <select name="action" className="input" defaultValue="packed">
                  <option value="packed">Mark packed</option>
                  <option value="checked_out_at">Check out</option>
                  <option value="checked_in_at">Check in</option>
                </select>
              </div>
              <SaveButton className="btn-primary px-3 py-2 text-xs">Apply</SaveButton>
            </form>
            <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
              {equipment
                .filter((r) => r.system_id)
                .map((r) => {
                  const overdue =
                    eventDate &&
                    isGearCaseOverdue({
                      eventDate,
                      checkedOutAt: r.checked_out_at,
                      checkedInAt: r.checked_in_at,
                    });
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <div>
                        <span className="text-sm font-semibold">{r.system?.name ?? "?"}</span>
                        {r.system?.qr_code && (
                          <span className="ml-2 text-[10px] text-zinc-500">{r.system.qr_code}</span>
                        )}
                        {overdue && (
                          <span className="ml-2 text-[10px] font-bold text-red-600">Overdue</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <form action={toggleEquipmentPacked.bind(null, eventId, r.id, !r.packed)}>
                          <button className={`rounded px-2 py-1 font-semibold ${r.packed ? "bg-emerald-500/20 text-emerald-700" : "bg-black/5 dark:bg-white/10"}`}>
                            {r.packed ? "Packed" : "Pack"}
                          </button>
                        </form>
                        {!r.checked_out_at ? (
                          <form action={markEquipment.bind(null, eventId, r.id, "checked_out_at")}>
                            <button className="rounded bg-black/5 px-2 py-1 font-semibold dark:bg-white/10">Out</button>
                          </form>
                        ) : (
                          <span className="rounded bg-amber-500/15 px-2 py-1 font-semibold text-amber-700">Out</span>
                        )}
                        {!r.checked_in_at ? (
                          <form action={markEquipment.bind(null, eventId, r.id, "checked_in_at")}>
                            <button className="rounded bg-black/5 px-2 py-1 font-semibold dark:bg-white/10">In</button>
                          </form>
                        ) : (
                          <span className="rounded bg-emerald-500/15 px-2 py-1 font-semibold text-emerald-700">In</span>
                        )}
                        <form action={removeEventEquipment.bind(null, eventId, r.id)}>
                          <button className="px-1 font-semibold text-red-600">✕</button>
                        </form>
                      </div>
                    </li>
                  );
                })}
              {equipment.filter((r) => r.system_id).length === 0 && (
                <li className="py-3 text-sm text-zinc-500">No cases assigned yet.</li>
              )}
            </ul>
          </div>
          )}

          <details className="group" open={!gearReady}>
            <summary className="cursor-pointer select-none text-sm font-semibold text-zinc-600 dark:text-zinc-400">
              All equipment (loose items, assign any item or case)
            </summary>
            <div className="mt-3">{equipmentChecklist}</div>
          </details>
        </div>

        <aside className="space-y-5 min-w-0">
          <div className="card p-4">
            <h2 className="card-title">Who is free on this date</h2>
            {!eventDate ? (
              <p className="text-sm text-zinc-500">Set an event date to see who is free.</p>
            ) : freeStaff.length === 0 ? (
              <p className="text-sm text-zinc-500">Everyone active is already booked or on this event.</p>
            ) : (
              <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
                {freeStaff.map((e) => (
                  <li key={e.id} className="rounded-md px-2 py-1 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                    {displayStaffName(e)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {venueBlock}

          <div className="card p-4">
            <h2 className="card-title">Vendors</h2>
            <ul className="mb-3 space-y-2 text-sm">
              {vendors.map((v) => (
                <li key={v.id} className="flex items-start justify-between gap-2">
                  <div>
                    <Link
                      href={`/vendors/${v.vendor?.id}`}
                      className="font-semibold text-brand hover:underline dark:text-brand-lighter"
                    >
                      {v.vendor?.company_name ?? "Vendor"}
                    </Link>
                    <div className="text-[11px] text-zinc-500">{v.role}</div>
                    {v.notes && <div className="text-[11px] text-zinc-600 dark:text-zinc-400">{v.notes}</div>}
                  </div>
                  <form action={removeEventVendor.bind(null, eventId, v.id)}>
                    <button className="text-[11px] font-semibold text-red-600 hover:underline">Remove</button>
                  </form>
                </li>
              ))}
              {vendors.length === 0 && <li className="text-zinc-500">None yet.</li>}
            </ul>
            <form action={addEventVendor.bind(null, eventId)} className="space-y-2">
              <EntityPicker kind="vendor" name="vendor_id" required compact />
              <input name="role" defaultValue="Vendor" className="input w-full text-xs" placeholder="Role" />
              <input name="notes" className="input w-full text-xs" placeholder="Note (e.g. arrives at 2 PM)" />
              <SaveButton className="btn-primary w-full px-3 py-1.5 text-xs" savedLabel="Added">
                Add vendor
              </SaveButton>
            </form>
          </div>

          <div className="card p-4">
            <h2 className="card-title">Load-in notes</h2>
            <form action={addLogisticsNote.bind(null, eventId)} className="mb-3 flex gap-2">
              <input name="body" placeholder="Dock, elevator, parking…" className="input w-full text-xs" />
              <SaveButton className="btn-primary px-3 text-xs" savedLabel="Added">
                Add
              </SaveButton>
            </form>
            <ul className="space-y-2 text-xs">
              {logisticsNotes.map((n) => (
                <li key={n.id} className="rounded-lg bg-black/[0.04] p-2 dark:bg-white/[0.05]">
                  {n.body}
                </li>
              ))}
              {logisticsNotes.length === 0 && <li className="text-zinc-500">No load-in notes yet.</li>}
            </ul>
          </div>
        </aside>
      </div>

      <CrewStaffDrawer
        open={!!drawerStaff}
        onClose={() => setDrawerStaff(null)}
        eventId={eventId}
        staff={drawerStaff}
        punches={drawerStaff ? punchesByStaff[drawerStaff.id] ?? [] : []}
        canEditPunches={canEditPunches}
        canViewWages={canViewWages}
      />

      {picker && (
        <AssignCasePicker
          eventId={eventId}
          requirementId={picker.requirementId}
          gearTypeName={picker.gearTypeName}
          cases={buildCasePickerRows({
            systems: systemsForPicker,
            gearTypeId: picker.gearTypeId,
            casesOnDate,
            currentEventId: eventId,
            checkoutFlags: flagMap,
            allowOverride: canOverrideCases,
          })}
          canOverride={canOverrideCases}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}
