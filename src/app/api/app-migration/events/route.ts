import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireApiModule } from "@/lib/apiAuth";
import { loadMigrationTemplates, listMigrationEvents } from "@/lib/appMigration";
import {
  filterMigrationEvents,
  summarizeMigrationEvents,
  type AppStatusFilter,
  type BookingTypeFilter,
  type MigrationStatusFilter,
} from "@/lib/appMigrationLogic";

export const dynamic = "force-dynamic";

function asBool(v: string | null): boolean {
  return v === "1" || v === "true" || v === "yes";
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const denied = await requireApiModule("settings", "edit", supabase);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const from = sp.get("from");
  const to = sp.get("to");
  const includePast = asBool(sp.get("includePast"));
  const emailTemplateId = sp.get("emailTemplateId");
  const smsTemplateId = sp.get("smsTemplateId");

  try {
    const admin = createAdminClient();
    const templates = await loadMigrationTemplates(admin);
    const emailId = emailTemplateId || templates.defaultEmailTemplateId;
    const smsId = smsTemplateId || templates.defaultSmsTemplateId;

    const { events, todayYmd } = await listMigrationEvents(admin, {
      from,
      to,
      includePast,
      emailTemplateId: emailId,
      smsTemplateId: smsId,
    });

    // Optional server-side filter pass (UI also filters client-side for snappy presets).
    const bookingType = (sp.get("bookingType") as BookingTypeFilter) || "all";
    const appStatus = (sp.get("appStatus") as AppStatusFilter) || "all";
    const migrationStatus = (sp.get("migrationStatus") as MigrationStatusFilter) || "all";
    const search = sp.get("search") ?? "";
    const emailEnabled = Boolean(emailId);
    const smsEnabled = Boolean(smsId);

    const filtered =
      bookingType === "all" && appStatus === "all" && migrationStatus === "all" && !search.trim()
        ? events
        : filterMigrationEvents(events, {
            bookingType,
            appStatus,
            migrationStatus,
            search,
            emailEnabled,
            smsEnabled,
          });

    const summary = summarizeMigrationEvents(events, { emailEnabled, smsEnabled });

    return NextResponse.json({
      todayYmd,
      events: filtered,
      allEvents: events,
      summary,
      emailTemplates: templates.emailTemplates,
      smsTemplates: templates.smsTemplates,
      defaultEmailTemplateId: templates.defaultEmailTemplateId,
      defaultSmsTemplateId: templates.defaultSmsTemplateId,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load migration events." },
      { status: 500 },
    );
  }
}
