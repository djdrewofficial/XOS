import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireMobileStaffModule } from "@/lib/apiAuth";
import type { Access } from "@/lib/permissions";
import type { PlannerRole } from "@/lib/planning";

/** When resolveEventRole returns "staff", also enforce the web module grid + MFA
    (M3 / H2). Hosts and guests are unchanged. */
export async function enforceStaffModuleForEventRole(
  supabase: SupabaseClient,
  token: string,
  role: PlannerRole | null,
  moduleKey: string,
  need: Access = "view",
): Promise<NextResponse | null> {
  if (role !== "staff") return null;
  return requireMobileStaffModule(supabase, token, moduleKey, need);
}
