/* Load the current employee's live punches. Tolerates pre-00247 schemas
   (no staff_shift_id column) so the hub keeps working before migrations apply. */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PunchRowLite } from "@/lib/staffHome";

export async function loadOwnPunches(
  supabase: SupabaseClient,
  employeeId: string,
): Promise<PunchRowLite[]> {
  const withShift = await supabase
    .from("time_punches")
    .select("event_staff_id, staff_shift_id, punch_type, punched_at, deleted_at")
    .eq("employee_id", employeeId)
    .is("deleted_at", null)
    .order("punched_at");

  if (!withShift.error) {
    return (withShift.data ?? []) as PunchRowLite[];
  }

  if (!/column|schema cache|does not exist/i.test(withShift.error.message)) {
    throw new Error(withShift.error.message);
  }

  const legacy = await supabase
    .from("time_punches")
    .select("event_staff_id, punch_type, punched_at, deleted_at")
    .eq("employee_id", employeeId)
    .is("deleted_at", null)
    .order("punched_at");
  if (legacy.error) throw new Error(legacy.error.message);
  return ((legacy.data ?? []) as PunchRowLite[]).map((p) => ({
    ...p,
    staff_shift_id: null,
  }));
}
