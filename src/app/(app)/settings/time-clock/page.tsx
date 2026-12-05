import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_TIME_CLOCK_SETTINGS } from "@/lib/timeClock";
import TimeClockSettingsForm from "@/components/TimeClockSettingsForm";

export const dynamic = "force-dynamic";

export default async function TimeClockSettingsPage() {
  const supabase = await createClient();
  const { data: settings } = await supabase.from("time_clock_settings").select("*").eq("id", true).maybeSingle();

  if (!settings) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Time Clock</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Run migration{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">supabase/migrations/00230_time_clock.sql</code>{" "}
            in the Supabase SQL editor (or apply_migration), then refresh this page.
          </p>
        </div>
      </div>
    );
  }

  const s = {
    ...DEFAULT_TIME_CLOCK_SETTINGS,
    admin_edit_requires_reason: true as boolean,
    ...settings,
  };

  return (
    <div className="max-w-[1100px]">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title mb-2">Time Clock</h1>
          <p className="text-sm text-zinc-500">
            Rules for staff clock in/out, GPS capture, and hourly timesheet approval before payroll.
            Staff Settings still has the master &quot;Check In/Out System&quot; feature flag.
          </p>
        </div>
        <Link
          href="/time-clock"
          className="text-sm font-semibold text-brand hover:underline dark:text-brand-lighter"
        >
          Open Time Clock →
        </Link>
      </div>

      <TimeClockSettingsForm
        settings={{
          enabled: !!s.enabled,
          allow_punch_without_location: !!s.allow_punch_without_location,
          capture_distance: !!s.capture_distance,
          geofence_enabled: !!s.geofence_enabled,
          geofence_radius_m: Number(s.geofence_radius_m) || 500,
          geofence_mode: (s.geofence_mode as "off" | "warn" | "block") ?? "off",
          include_travel_for_hourly_punches: !!s.include_travel_for_hourly_punches,
          apply_rounding: !!s.apply_rounding,
          rounding_minutes: Number(s.rounding_minutes) || 15,
          apply_overtime: !!s.apply_overtime,
          overtime_weekly_hours: Number(s.overtime_weekly_hours) || 40,
          overtime_multiplier: Number(s.overtime_multiplier) || 1.5,
          apply_min_hours: !!s.apply_min_hours,
          min_hours: Number(s.min_hours) || 0,
          enable_breaks: !!s.enable_breaks,
          require_approval_before_payroll: !!s.require_approval_before_payroll,
          admin_edit_requires_reason: s.admin_edit_requires_reason !== false,
          missed_punch_grace_minutes: Number(s.missed_punch_grace_minutes) || 30,
        }}
      />
    </div>
  );
}
