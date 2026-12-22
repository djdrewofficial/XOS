import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireApiModule } from "@/lib/apiAuth";
import { prepareMigrationSend, sendMigrationBatch } from "@/lib/appMigration";

export const dynamic = "force-dynamic";
/** Batch sends can take a while with outbox drains; keep under Netlify limits. */
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const denied = await requireApiModule("settings", "edit", supabase);
  if (denied) return denied;

  let body: {
    eventIds?: unknown;
    emailTemplateId?: string | null;
    smsTemplateId?: string | null;
    sendEmail?: boolean;
    sendSms?: boolean;
    skipAlreadySent?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const admin = createAdminClient();
    // UI nulls a channel's template id to disable it. Omitted ids + no flag →
    // prepareMigrationSend defaults that channel to the migration template.
    const prepared = await prepareMigrationSend(admin, {
      eventIds: body.eventIds,
      emailTemplateId: body.emailTemplateId,
      smsTemplateId: body.smsTemplateId,
      sendEmail:
        typeof body.sendEmail === "boolean"
          ? body.sendEmail
          : body.emailTemplateId === undefined
            ? true
            : Boolean(typeof body.emailTemplateId === "string" && body.emailTemplateId.trim()),
      sendSms:
        typeof body.sendSms === "boolean"
          ? body.sendSms
          : body.smsTemplateId === undefined
            ? true
            : Boolean(typeof body.smsTemplateId === "string" && body.smsTemplateId.trim()),
      skipAlreadySent: body.skipAlreadySent,
    });
    if (!prepared.ok) {
      return NextResponse.json({ error: prepared.error }, { status: prepared.status });
    }

    const result = await sendMigrationBatch(admin, {
      eventIds: prepared.prepared.eventIds,
      prepared: prepared.prepared,
      concurrency: 3,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Send failed." },
      { status: 500 },
    );
  }
}
