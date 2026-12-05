"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  adminCloseOpenPunch,
  adminRecomputeDayHandoffs,
  adminUpsertPunch,
  approveStaffShift,
  approveTimesheet,
  unlockStaffShift,
  unlockTimesheet,
} from "@/app/(app)/time-clock/actions";
import {
  formatDurationHms,
  fromDatetimeLocalValue,
  runningDurationMs,
  toDatetimeLocalValue,
  type ClockedInRow,
  type HistoryAssignmentRow,
  type PunchAdminRow,
} from "@/lib/timeClockAdmin";
import { formatClockTime } from "@/lib/staffHome";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

const fmtPunch = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

type AssignmentOption = {
  id: string;
  label: string;
  employeeId: string;
  kind: "event" | "shift";
};

export default function TimeClockAdminClient({
  clockedIn,
  history,
  canEdit,
  assignmentOptions,
  pollMs = 30_000,
}: {
  clockedIn: ClockedInRow[];
  history: HistoryAssignmentRow[];
  canEdit: boolean;
  assignmentOptions: AssignmentOption[];
  pollMs?: number;
}) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState<PunchAdminRow | null>(null);
  const [addingFor, setAddingFor] = useState<HistoryAssignmentRow | null>(null);
  const [editForm, setEditForm] = useState({
    punched_at: "",
    punch_type: "in",
    event_staff_id: "",
    note: "",
  });

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  // Live refresh without realtime publication (polling).
  useEffect(() => {
    const id = window.setInterval(() => router.refresh(), pollMs);
    return () => window.clearInterval(id);
  }, [router, pollMs]);

  function run(fn: () => Promise<void>) {
    setErr(null);
    start(async () => {
      try {
        await fn();
        setReason("");
        setEditing(null);
        setAddingFor(null);
        router.refresh();
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Failed.");
      }
    });
  }

  const optionsForEmployee = useMemo(() => {
    const empId = editing?.employee_id ?? addingFor?.employeeId;
    if (!empId) return assignmentOptions.filter((a) => a.kind === "event");
    return assignmentOptions.filter((a) => a.employeeId === empId && a.kind === "event");
  }, [assignmentOptions, editing, addingFor]);

  function openEdit(p: PunchAdminRow) {
    setEditing(p);
    setEditForm({
      punched_at: toDatetimeLocalValue(p.punched_at),
      punch_type: p.punch_type,
      event_staff_id: p.event_staff_id ?? "",
      note: p.note ?? "",
    });
  }

  return (
    <div className="space-y-5">
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-200">
          {err}
        </div>
      )}

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <div>
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Clocked in now</h2>
            <p className="text-xs text-zinc-500">
              Open punches across events and general shifts · refreshes every {Math.round(pollMs / 1000)}s
            </p>
          </div>
          <button
            type="button"
            className="text-xs font-semibold text-brand hover:underline dark:text-brand-lighter"
            onClick={() => router.refresh()}
          >
            Refresh
          </button>
        </div>
        {clockedIn.length === 0 ? (
          <p className="px-4 py-6 text-sm text-zinc-500">Nobody is punched in right now.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {clockedIn.map((r) => (
              <li
                key={`${r.employeeId}-${r.parentId}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-zinc-900 dark:text-white">{r.name}</p>
                  <p className="text-xs text-zinc-500">{r.label}</p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Since {formatClockTime(r.since)} ·{" "}
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      {formatDurationHms(runningDurationMs(r.since, now))}
                    </span>
                    {r.locationMissing ? (
                      <span className="ml-2 text-amber-700 dark:text-amber-300">· no location</span>
                    ) : (
                      <span className="ml-2 text-emerald-700 dark:text-emerald-400">· GPS captured</span>
                    )}
                  </p>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    disabled={pending || !reason.trim()}
                    className="rounded-md bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 dark:bg-zinc-200 dark:text-zinc-900"
                    title={!reason.trim() ? "Enter a reason below first" : "Clock out this person"}
                    onClick={() =>
                      run(async () => {
                        const fd = new FormData();
                        fd.set("employee_id", r.employeeId);
                        fd.set("punched_at", new Date().toISOString());
                        fd.set("reason", reason);
                        await adminCloseOpenPunch(fd);
                      })
                    }
                  >
                    Close punch
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canEdit && (
        <div className="card px-4 py-3">
          <label className="block text-sm">
            <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Reason for admin changes
            </span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="input mt-1 w-full max-w-xl"
              placeholder="Required for edit / add / delete / close / approve unlock"
            />
          </label>
        </div>
      )}

      <section className="card overflow-hidden">
        <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Punch history</h2>
          <p className="text-xs text-zinc-500">
            Filter with the form above. Hours and pay use the same rules as payroll.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500 dark:bg-white/[0.03]">
              <tr>
                <th className="px-3 py-2 font-semibold">Staff</th>
                <th className="px-3 py-2 font-semibold">Event / shift</th>
                <th className="px-3 py-2 font-semibold">In</th>
                <th className="px-3 py-2 font-semibold">Out</th>
                <th className="px-3 py-2 font-semibold">Hours</th>
                <th className="px-3 py-2 font-semibold">Rate</th>
                <th className="px-3 py-2 font-semibold">Pay</th>
                <th className="px-3 py-2 font-semibold">Status</th>
                <th className="px-3 py-2 font-semibold">Flags</th>
                <th className="px-3 py-2 font-semibold"> </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {history.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-3 py-8 text-center text-zinc-500">
                    No punches in this range.
                  </td>
                </tr>
              )}
              {history.map((row) => (
                <tr key={`${row.kind}-${row.parentId}`} className="align-top">
                  <td className="px-3 py-2.5 font-medium text-zinc-900 dark:text-white">
                    {row.employeeName}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="max-w-[220px]">
                      {row.eventId ? (
                        <a
                          href={`/events/${row.eventId}?tab=staff`}
                          className="font-medium text-brand hover:underline dark:text-brand-lighter"
                        >
                          {row.label}
                        </a>
                      ) : (
                        <span className="font-medium text-zinc-800 dark:text-zinc-200">{row.label}</span>
                      )}
                      {row.eventDate && (
                        <div className="text-[11px] text-zinc-500">{row.eventDate}</div>
                      )}
                    </div>
                    <ul className="mt-2 space-y-1 text-[11px] text-zinc-500">
                      {row.punches.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-1">
                          <span
                            className={`font-bold uppercase ${
                              p.punch_type === "in" ? "text-emerald-700 dark:text-emerald-400" : ""
                            }`}
                          >
                            {p.punch_type}
                          </span>
                          <span>{fmtPunch(p.punched_at)}</span>
                          {p.source === "admin" && <span className="text-amber-700">· admin</span>}
                          {p.source === "backfill" && <span>· handoff</span>}
                          {p.edited && <span className="rounded bg-amber-100 px-1 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">edited</span>}
                          {canEdit && (
                            <button
                              type="button"
                              className="ml-1 text-brand hover:underline dark:text-brand-lighter"
                              onClick={() => openEdit(p)}
                            >
                              Edit
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">{fmtPunch(row.clockIn)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5">{fmtPunch(row.clockOut)}</td>
                  <td className="px-3 py-2.5">{row.hours.toFixed(2)}</td>
                  <td className="px-3 py-2.5">{money(row.rate)}</td>
                  <td className="px-3 py-2.5">{money(row.pay)}</td>
                  <td className="px-3 py-2.5">
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium dark:bg-white/10">
                      {row.statusLabel}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-[11px]">
                    {row.locationMissing && (
                      <div className="text-amber-700 dark:text-amber-300">no location</div>
                    )}
                    {row.edited && <div className="text-amber-700 dark:text-amber-300">edited</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    {canEdit && (
                      <div className="flex flex-col gap-1">
                        <button
                          type="button"
                          disabled={pending}
                          className="text-left text-xs font-semibold text-brand hover:underline disabled:opacity-40 dark:text-brand-lighter"
                          onClick={() => setAddingFor(row)}
                        >
                          Add punch
                        </button>
                        {row.hasOpenPunch && (
                          <button
                            type="button"
                            disabled={pending || !reason.trim()}
                            className="text-left text-xs font-semibold text-zinc-700 hover:underline disabled:opacity-40 dark:text-zinc-300"
                            onClick={() =>
                              run(async () => {
                                const fd = new FormData();
                                fd.set("employee_id", row.employeeId);
                                fd.set("punched_at", new Date().toISOString());
                                fd.set("reason", reason);
                                await adminCloseOpenPunch(fd);
                              })
                            }
                          >
                            Close open
                          </button>
                        )}
                        {row.kind === "event" &&
                          !row.hasOpenPunch &&
                          row.status !== "paid" &&
                          row.status !== "locked" &&
                          row.status !== "approved" && (
                            <button
                              type="button"
                              disabled={pending}
                              className="text-left text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-40 dark:text-emerald-400"
                              onClick={() => run(() => approveTimesheet(row.parentId))}
                            >
                              Approve
                            </button>
                          )}
                        {row.kind === "shift" &&
                          !row.hasOpenPunch &&
                          (row.status === "open" || row.status === "submitted") && (
                            <button
                              type="button"
                              disabled={pending}
                              className="text-left text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-40 dark:text-emerald-400"
                              onClick={() => run(() => approveStaffShift(row.parentId))}
                            >
                              Approve
                            </button>
                          )}
                        {row.kind === "event" &&
                          (row.status === "locked" || row.status === "approved") && (
                            <button
                              type="button"
                              disabled={pending || !reason.trim()}
                              className="text-left text-xs font-semibold text-zinc-600 hover:underline disabled:opacity-40"
                              onClick={() =>
                                run(async () => {
                                  const fd = new FormData();
                                  fd.set("reason", reason);
                                  await unlockTimesheet(row.parentId, fd);
                                })
                              }
                            >
                              Unapprove
                            </button>
                          )}
                        {row.kind === "shift" &&
                          (row.status === "locked" || row.status === "approved") && (
                            <button
                              type="button"
                              disabled={pending || !reason.trim()}
                              className="text-left text-xs font-semibold text-zinc-600 hover:underline disabled:opacity-40"
                              onClick={() =>
                                run(async () => {
                                  const fd = new FormData();
                                  fd.set("reason", reason);
                                  await unlockStaffShift(row.parentId, fd);
                                })
                              }
                            >
                              Unapprove
                            </button>
                          )}
                        {row.kind === "event" && row.clockIn && row.clockOut && (
                          <button
                            type="button"
                            disabled={pending || !reason.trim()}
                            className="text-left text-xs font-semibold text-zinc-600 hover:underline disabled:opacity-40"
                            title="Rebuild auto handoffs between events using the same server math as Clock out"
                            onClick={() =>
                              run(async () => {
                                const fd = new FormData();
                                fd.set("employee_id", row.employeeId);
                                fd.set("open_event_staff_id", row.parentId);
                                fd.set("real_in_at", row.clockIn!);
                                fd.set("real_out_at", row.clockOut!);
                                fd.set("reason", reason);
                                await adminRecomputeDayHandoffs(fd);
                              })
                            }
                          >
                            Recompute split
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {editing && canEdit && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div className="card w-full max-w-lg p-5 shadow-xl">
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">Edit punch</h3>
            <p className="mt-1 text-xs text-zinc-500">
              Changes require a reason and are audited. Timesheet unlocks automatically if it was approved.
            </p>
            <div className="mt-4 space-y-3">
              <label className="block text-sm">
                <span className="label-xs">Type</span>
                <select
                  className="input w-full"
                  value={editForm.punch_type}
                  onChange={(e) => setEditForm((f) => ({ ...f, punch_type: e.target.value }))}
                >
                  <option value="in">In</option>
                  <option value="out">Out</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="label-xs">Time</span>
                <input
                  type="datetime-local"
                  className="input w-full"
                  value={editForm.punched_at}
                  onChange={(e) => setEditForm((f) => ({ ...f, punched_at: e.target.value }))}
                />
              </label>
              {editing.event_staff_id && (
                <label className="block text-sm">
                  <span className="label-xs">Reassign event assignment</span>
                  <select
                    className="input w-full"
                    value={editForm.event_staff_id}
                    onChange={(e) => setEditForm((f) => ({ ...f, event_staff_id: e.target.value }))}
                  >
                    {optionsForEmployee.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block text-sm">
                <span className="label-xs">Note</span>
                <input
                  className="input w-full"
                  value={editForm.note}
                  onChange={(e) => setEditForm((f) => ({ ...f, note: e.target.value }))}
                />
              </label>
            </div>
            <div className="mt-5 flex flex-wrap justify-between gap-2">
              <button
                type="button"
                disabled={pending || !reason.trim()}
                className="rounded-md border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-40 dark:border-red-800 dark:text-red-300"
                onClick={() => {
                  if (!window.confirm("Delete this punch? This soft-deletes it and is audited.")) return;
                  run(async () => {
                    const fd = new FormData();
                    fd.set("action", "delete");
                    fd.set("punch_id", editing.id);
                    fd.set("reason", reason);
                    await adminUpsertPunch(fd);
                  });
                }}
              >
                Delete
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-semibold dark:border-white/20"
                  onClick={() => setEditing(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={pending || !reason.trim()}
                  className="rounded-md bg-brand px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
                  onClick={() =>
                    run(async () => {
                      const iso = fromDatetimeLocalValue(editForm.punched_at);
                      if (!iso) throw new Error("Invalid time.");
                      const fd = new FormData();
                      fd.set("action", "update");
                      fd.set("punch_id", editing.id);
                      fd.set("punch_type", editForm.punch_type);
                      fd.set("punched_at", iso);
                      fd.set("note", editForm.note);
                      fd.set("location_missing", editing.location_missing ? "1" : "0");
                      if (editing.lat != null) fd.set("lat", String(editing.lat));
                      if (editing.lng != null) fd.set("lng", String(editing.lng));
                      if (editForm.event_staff_id) fd.set("event_staff_id", editForm.event_staff_id);
                      fd.set("reason", reason);
                      await adminUpsertPunch(fd);
                    })
                  }
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {addingFor && canEdit && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div className="card w-full max-w-lg p-5 shadow-xl">
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">Add missing punch</h3>
            <p className="mt-1 text-xs text-zinc-500">{addingFor.employeeName} · {addingFor.label}</p>
            <AddPunchForm
              pending={pending}
              reason={reason}
              onCancel={() => setAddingFor(null)}
              onSave={(punchType, localTime) =>
                run(async () => {
                  const iso = fromDatetimeLocalValue(localTime);
                  if (!iso) throw new Error("Invalid time.");
                  const fd = new FormData();
                  fd.set("action", "insert");
                  if (addingFor.kind === "shift") fd.set("staff_shift_id", addingFor.parentId);
                  else fd.set("event_staff_id", addingFor.parentId);
                  fd.set("punch_type", punchType);
                  fd.set("punched_at", iso);
                  fd.set("location_missing", "1");
                  fd.set("reason", reason);
                  await adminUpsertPunch(fd);
                })
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}

function AddPunchForm({
  pending,
  reason,
  onCancel,
  onSave,
}: {
  pending: boolean;
  reason: string;
  onCancel: () => void;
  onSave: (punchType: string, localTime: string) => void;
}) {
  const [punchType, setPunchType] = useState("in");
  const [localTime, setLocalTime] = useState(() => toDatetimeLocalValue(new Date().toISOString()));
  return (
    <div className="mt-4 space-y-3">
      <label className="block text-sm">
        <span className="label-xs">Type</span>
        <select className="input w-full" value={punchType} onChange={(e) => setPunchType(e.target.value)}>
          <option value="in">In</option>
          <option value="out">Out</option>
        </select>
      </label>
      <label className="block text-sm">
        <span className="label-xs">Time</span>
        <input
          type="datetime-local"
          className="input w-full"
          value={localTime}
          onChange={(e) => setLocalTime(e.target.value)}
        />
      </label>
      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-semibold dark:border-white/20"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={pending || !reason.trim()}
          className="rounded-md bg-brand px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
          onClick={() => onSave(punchType, localTime)}
        >
          Add
        </button>
      </div>
    </div>
  );
}
