"use client";

import { useEffect } from "react";
import {
  removeStaff,
  updateStaffDetails,
  toggleStaffPortal,
} from "@/app/(app)/events/actions";
import AdminPunchPanel, { type PunchRow } from "@/components/AdminPunchPanel";
import type { Employee } from "@/lib/types";

export type DrawerStaff = {
  id: string;
  role: string;
  pay_type?: string | null;
  flat_wage?: number | null;
  hourly_rate_override?: number | null;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  portal_visible: boolean;
  timesheet_status?: string | null;
  timesheet_hours?: number | null;
  timesheet_amount?: number | null;
  employee: Employee | null;
};

/**
 * Side drawer with the classic staff edit form (role, pay, times, notes, punches).
 * Pay fields render only when canViewWages is true.
 */
export default function CrewStaffDrawer({
  open,
  onClose,
  eventId,
  staff,
  punches,
  canEditPunches,
  canViewWages,
}: {
  open: boolean;
  onClose: () => void;
  eventId: string;
  staff: DrawerStaff | null;
  punches: PunchRow[];
  canEditPunches: boolean;
  canViewWages: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !staff) return null;

  const input =
    "rounded-md border border-zinc-300 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.04] px-3 py-2 text-sm focus:border-brand-light/70 focus:outline-none";
  const name = staff.employee
    ? `${staff.employee.first_name} ${staff.employee.last_name}`
    : "Staff";

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Edit ${name}`}
        className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl dark:bg-zinc-950"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-white/10">
          <div>
            <h2 className="text-base font-bold text-zinc-900 dark:text-white">{name}</h2>
            <p className="text-xs text-zinc-500">{staff.role}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-zinc-400 hover:bg-black/5 hover:text-zinc-700 dark:hover:bg-white/10"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <form action={toggleStaffPortal.bind(null, eventId, staff.id, !staff.portal_visible)}>
            <button
              className={`w-full rounded-lg px-2 py-1.5 text-xs font-bold ${
                staff.portal_visible
                  ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                  : "bg-zinc-200 text-zinc-600 dark:bg-zinc-700/50 dark:text-zinc-400"
              }`}
            >
              Employee Portal: {staff.portal_visible ? "Visible" : "Hidden"}
            </button>
          </form>

          <form action={updateStaffDetails.bind(null, eventId, staff.id)} className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2 sm:col-span-1">
                <label className="label-xs">Role</label>
                <input name="role" defaultValue={staff.role} className={`${input} w-full`} />
              </div>
              {canViewWages && (
                <>
                  <div>
                    <label className="label-xs">Pay type</label>
                    <select name="pay_type" defaultValue={staff.pay_type ?? "flat"} className={`${input} w-full`}>
                      <option value="flat">Flat</option>
                      <option value="hourly">Hourly</option>
                    </select>
                  </div>
                  <div>
                    <label className="label-xs">Flat wage ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      name="flat_wage"
                      defaultValue={staff.flat_wage ?? ""}
                      className={`${input} w-full`}
                    />
                  </div>
                  <div>
                    <label className="label-xs">Hourly override ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      name="hourly_rate_override"
                      defaultValue={staff.hourly_rate_override ?? ""}
                      placeholder={
                        staff.employee?.hourly_rate != null
                          ? `Default ${staff.employee.hourly_rate}`
                          : "Employee rate"
                      }
                      className={`${input} w-full`}
                    />
                  </div>
                </>
              )}
              <div>
                <label className="label-xs">Start time</label>
                <input type="time" name="start_time" defaultValue={staff.start_time ?? ""} className={`${input} w-full`} />
              </div>
              <div>
                <label className="label-xs">End time</label>
                <input type="time" name="end_time" defaultValue={staff.end_time ?? ""} className={`${input} w-full`} />
              </div>
            </div>
            <div>
              <label className="label-xs">Notes / tasks</label>
              <textarea
                name="notes"
                rows={3}
                defaultValue={staff.notes ?? ""}
                placeholder="What this person is doing on site"
                className={`${input} w-full`}
              />
            </div>
            <button className="btn-ghost px-4 py-1.5 text-xs">Save details</button>
          </form>

          <AdminPunchPanel
            eventStaffId={staff.id}
            punches={punches}
            payType={staff.pay_type ?? "flat"}
            timesheetStatus={staff.timesheet_status ?? "open"}
            timesheetHours={staff.timesheet_hours ?? null}
            timesheetAmount={staff.timesheet_amount ?? null}
            canEdit={canEditPunches}
          />

          <form action={removeStaff.bind(null, eventId, staff.id)}>
            <button className="text-xs font-semibold text-red-600 hover:underline dark:text-red-400">
              Remove from event
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
