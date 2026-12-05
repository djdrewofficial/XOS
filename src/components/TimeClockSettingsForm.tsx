"use client";

import { useState } from "react";
import Link from "next/link";
import { Section, Row, CheckBoxField } from "@/components/SettingsForm";
import SaveButton from "@/components/SaveButton";
import { saveTimeClockSettings } from "@/app/(app)/settings/time-clock/actions";
import type { TimeClockSettingsLite } from "@/lib/timeClock";

type Settings = Required<
  Pick<
    TimeClockSettingsLite,
    | "enabled"
    | "allow_punch_without_location"
    | "capture_distance"
    | "geofence_enabled"
    | "geofence_radius_m"
    | "geofence_mode"
    | "include_travel_for_hourly_punches"
    | "apply_rounding"
    | "rounding_minutes"
    | "apply_overtime"
    | "overtime_weekly_hours"
    | "overtime_multiplier"
    | "apply_min_hours"
    | "min_hours"
    | "enable_breaks"
    | "require_approval_before_payroll"
    | "admin_edit_requires_reason"
    | "missed_punch_grace_minutes"
  >
>;

export default function TimeClockSettingsForm({ settings }: { settings: Settings }) {
  const s = settings;
  const [geofenceOn, setGeofenceOn] = useState(!!s.geofence_enabled);
  const [roundingOn, setRoundingOn] = useState(!!s.apply_rounding);
  const [otOn, setOtOn] = useState(!!s.apply_overtime);
  const [minOn, setMinOn] = useState(!!s.apply_min_hours);

  return (
    <form action={saveTimeClockSettings} className="space-y-5">
      <Section title="Company policy">
        <Row
          label="Time clock enabled"
          hint="When off, staff cannot punch (even if Check In/Out is on in Staff Settings)."
        >
          <CheckBoxField name="enabled" label="Enabled" defaultChecked={!!s.enabled} />
        </Row>
        <Row
          label="Allow punch without location"
          hint="When location is denied, save the punch and flag it “no location”. GPS is reference-only — no distance warnings or blocking under current policy."
        >
          <CheckBoxField
            name="allow_punch_without_location"
            label="Allow"
            defaultChecked={!!s.allow_punch_without_location}
          />
        </Row>
        <Row
          label="Store distance from venue"
          hint="Records distance on each punch for reference. Does not warn or block."
        >
          <CheckBoxField name="capture_distance" label="Store distance" defaultChecked={!!s.capture_distance} />
        </Row>
        <Row
          label="Approval before payroll"
          hint="Hourly timesheets must be approved/locked before Payroll generate. Matches company policy: approval before every payout."
        >
          <CheckBoxField
            name="require_approval_before_payroll"
            label="Require approval"
            defaultChecked={!!s.require_approval_before_payroll}
          />
        </Row>
        <Row
          label="Admin edit reason"
          hint="Office-only punch edits always require a reason and write an audit trail."
        >
          <CheckBoxField
            name="admin_edit_requires_reason"
            label="Require reason"
            defaultChecked={s.admin_edit_requires_reason !== false}
          />
        </Row>
        <Row
          label="Missed-punch grace (minutes)"
          hint="How long after scheduled start before payroll flags a missing clock-in."
        >
          <input
            type="number"
            min={0}
            name="missed_punch_grace_minutes"
            defaultValue={s.missed_punch_grace_minutes ?? 30}
            className="input w-40"
          />
        </Row>
        <div className="px-4 py-3 text-sm text-zinc-600 dark:text-zinc-400">
          Current policy: no rounding, no overtime, no minimum hours, no breaks, clocked time only
          (no venue travel add-on). Manage punches on the{" "}
          <Link href="/time-clock" className="font-semibold text-brand underline dark:text-brand-lighter">
            Time Clock
          </Link>{" "}
          page.
        </div>
      </Section>

      <details className="card overflow-hidden group">
        <summary className="cursor-pointer list-none bg-gradient-to-r from-brand to-brand-light px-4 py-2.5 text-sm font-semibold tracking-wide text-white">
          ADVANCED (NOT USED BY CURRENT POLICY)
          <span className="ml-2 text-xs font-normal opacity-80 group-open:hidden">· click to expand</span>
        </summary>
        <div className="divide-y divide-zinc-100 dark:divide-white/[0.05]">
          <Row
            label="Geofence"
            hint="Not used by current policy (GPS is reference only). Leave off."
          >
            <label className="inline-flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-300 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
              <input
                type="checkbox"
                name="geofence_enabled"
                defaultChecked={!!s.geofence_enabled}
                className="size-4 accent-brand-light"
                onChange={(e) => setGeofenceOn(e.target.checked)}
              />
              Enable geofence
            </label>
          </Row>
          {/* Keep dependent fields mounted so Save does not wipe stored values. */}
          <div className={geofenceOn ? "" : "hidden"}>
            <Row label="Geofence radius (meters)">
              <input
                type="number"
                name="geofence_radius_m"
                min={1}
                defaultValue={s.geofence_radius_m ?? 500}
                className="input w-40"
              />
            </Row>
            <Row label="Geofence mode">
              <select name="geofence_mode" defaultValue={s.geofence_mode ?? "off"} className="input w-48">
                <option value="off">Off (capture only)</option>
                <option value="warn">Warn (still allow)</option>
                <option value="block">Block outside radius</option>
              </select>
            </Row>
          </div>
          {!geofenceOn && (
            <>
              <input type="hidden" name="geofence_radius_m" value={String(s.geofence_radius_m ?? 500)} />
              <input type="hidden" name="geofence_mode" value={s.geofence_mode ?? "off"} />
            </>
          )}

          <Row
            label="Add venue travel time"
            hint="Company policy pays clocked time only — staff clock in before travel."
          >
            <CheckBoxField
              name="include_travel_for_hourly_punches"
              label="Add travel"
              defaultChecked={!!s.include_travel_for_hourly_punches}
            />
          </Row>

          <Row label="Round punch hours" hint="Company policy: no rounding.">
            <label className="inline-flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-300 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
              <input
                type="checkbox"
                name="apply_rounding"
                defaultChecked={!!s.apply_rounding}
                className="size-4 accent-brand-light"
                onChange={(e) => setRoundingOn(e.target.checked)}
              />
              Round hours
            </label>
          </Row>
          <div className={roundingOn ? "" : "hidden"}>
            <Row label="Rounding increment (minutes)">
              <select name="rounding_minutes" defaultValue={String(s.rounding_minutes ?? 15)} className="input w-40">
                {[1, 5, 6, 10, 15, 30].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Row>
          </div>
          {!roundingOn && <input type="hidden" name="rounding_minutes" value={String(s.rounding_minutes ?? 15)} />}

          <Row label="Weekly overtime" hint="Company policy: no overtime multiplier.">
            <label className="inline-flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-300 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
              <input
                type="checkbox"
                name="apply_overtime"
                defaultChecked={!!s.apply_overtime}
                className="size-4 accent-brand-light"
                onChange={(e) => setOtOn(e.target.checked)}
              />
              Apply weekly OT
            </label>
          </Row>
          <div className={otOn ? "" : "hidden"}>
            <Row label="OT weekly threshold (hours)">
              <input
                type="number"
                step="0.1"
                name="overtime_weekly_hours"
                defaultValue={s.overtime_weekly_hours ?? 40}
                className="input w-40"
              />
            </Row>
            <Row label="OT multiplier">
              <input
                type="number"
                step="0.1"
                name="overtime_multiplier"
                defaultValue={s.overtime_multiplier ?? 1.5}
                className="input w-40"
              />
            </Row>
          </div>
          {!otOn && (
            <>
              <input type="hidden" name="overtime_weekly_hours" value={String(s.overtime_weekly_hours ?? 40)} />
              <input type="hidden" name="overtime_multiplier" value={String(s.overtime_multiplier ?? 1.5)} />
            </>
          )}

          <Row label="Minimum hours" hint="Company policy: no minimum hours.">
            <label className="inline-flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-300 bg-zinc-50 px-3.5 py-2 text-sm text-zinc-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
              <input
                type="checkbox"
                name="apply_min_hours"
                defaultChecked={!!s.apply_min_hours}
                className="size-4 accent-brand-light"
                onChange={(e) => setMinOn(e.target.checked)}
              />
              Enforce minimum
            </label>
          </Row>
          <div className={minOn ? "" : "hidden"}>
            <Row label="Minimum hours">
              <input type="number" step="0.25" name="min_hours" defaultValue={s.min_hours ?? 0} className="input w-40" />
            </Row>
          </div>
          {!minOn && <input type="hidden" name="min_hours" value={String(s.min_hours ?? 0)} />}

          <Row label="Break punches" hint="Not used yet — only in/out pairs.">
            <CheckBoxField name="enable_breaks" label="Enable breaks (future)" defaultChecked={!!s.enable_breaks} />
          </Row>
        </div>
      </details>

      <div className="flex justify-end">
        <SaveButton>Save Time Clock Settings</SaveButton>
      </div>
    </form>
  );
}
