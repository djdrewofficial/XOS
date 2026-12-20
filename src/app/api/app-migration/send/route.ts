import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireApiModule } from "@/lib/apiAuth";
import { sendMigrationBatch } from "@/lib/appMigration";
import { validateSendPayload } from "@/lib/appMigrationLogic";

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
    skipAlreadySent?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const validated = validateSendPayload({
    eventIds: body.eventIds,
    emailTemplateId: body.emailTemplateId,
    smsTemplateId: body.smsTemplateId,
  });
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: validated.status });
  }

  try {
    const admin = createAdminClient();
    const result = await sendMigrationBatch(admin, {
      eventIds: validated.eventIds,
      emailTemplateId: body.emailTemplateId,
      smsTemplateId: body.smsTemplateId,
      skipAlreadySent: body.skipAlreadySent !== false,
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
