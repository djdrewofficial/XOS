import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { requireApiUser } from "@/lib/apiAuth";
import { getMe } from "@/lib/auth";
import { resolveEventSource } from "@/lib/eventSource";
import { calendarTimingHeader, loadMonthCalendarPayload } from "@/lib/dashboardCalendar";
import { markMs } from "@/lib/serverTiming";

export const dynamic = "force-dynamic";

/** Month calendar JSON for client-side dashboard month switches (no full RSC). */
export async function GET(request: Request) {
  const t0 = performance.now();
  const supabase = await createClient();
  const me = await requireApiUser(supabase);
  if (me instanceof NextResponse) return me;

  // Field staff use StaffHomeView, not the office calendar widget.
  if (me.fieldStaff) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const tAuth = performance.now();
  const { searchParams } = new URL(request.url);
  const m = searchParams.get("m");

  // Re-resolve fieldStaff via getMe (React cache) so eventSource matches widgets.
  const identity = await getMe(supabase);
  const src = await resolveEventSource(supabase, !!identity?.fieldStaff);

  const tLoad0 = performance.now();
  const payload = await loadMonthCalendarPayload(supabase, m, src);
  const tDone = performance.now();

  const marks = {
    auth: markMs(t0, tAuth),
    load: markMs(tLoad0, tDone),
    total: markMs(t0, tDone),
  };

  const res = NextResponse.json(payload);
  res.headers.set("Server-Timing", calendarTimingHeader(marks));
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
