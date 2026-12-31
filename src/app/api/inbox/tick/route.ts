import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireApiModule } from "@/lib/apiAuth";
import { runSilentConversationSync } from "@/lib/ghlSilentSync";

/* Light incremental sync, polled by the open inbox UI (~25s). Session-only —
   the middleware login wall plus this inbox-access check keep it private.
   Goes through silent sync so notifications / Camila / auto-replies stay off
   unless company_settings flags explicitly enable them (defaults OFF). */

export const dynamic = "force-dynamic";

export async function POST() {
  const supabase = await createClient();
  const denied = await requireApiModule("inbox", "view", supabase);
  if (denied) return denied;

  const result = await runSilentConversationSync(createAdminClient(), {
    maxPages: 1,
    claimSeconds: 20,
  });
  return NextResponse.json(result);
}
