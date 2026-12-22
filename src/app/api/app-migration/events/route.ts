import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireApiModule } from "@/lib/apiAuth";
import { loadMigrationEventsPayload } from "@/lib/appMigration";

export const dynamic = "force-dynamic";

function asBool(v: string | null): boolean {
  return v === "1" || v === "true" || v === "yes";
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const denied = await requireApiModule("settings", "edit", supabase);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const limitRaw = sp.get("limit");
  const limit = limitRaw ? Number(limitRaw) : null;

  try {
    const admin = createAdminClient();
    const payload = await loadMigrationEventsPayload(admin, {
      from: sp.get("from"),
      to: sp.get("to"),
      includePast: asBool(sp.get("includePast")),
      bookingType: sp.get("bookingType"),
      appStatus: sp.get("appStatus"),
      migrationStatus: sp.get("migrationStatus"),
      search: sp.get("search") ?? "",
      emailTemplateId: sp.get("emailTemplateId"),
      smsTemplateId: sp.get("smsTemplateId"),
      limit: Number.isFinite(limit) ? limit : null,
    });
    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load migration events." },
      { status: 500 },
    );
  }
}
