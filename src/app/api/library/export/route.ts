import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authenticateLibraryDevice, bearerFromRequest, requireScope } from "@/lib/library/deviceAuth";
import { buildExportSelections, recordExport } from "@/lib/library/prep";
import { isRateLimited, recordRateHit } from "@/lib/rateLimit";
import { z } from "zod";

export const runtime = "nodejs";

const bodySchema = z.object({
  prepRunId: z.string().uuid(),
  format: z.enum(["serato_crate", "m3u8"]),
  name: z.string().min(1).max(200),
});

export async function POST(req: Request) {
  const admin = createAdminClient();
  const authResult = await authenticateLibraryDevice(admin, bearerFromRequest(req));
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  if (!requireScope(authResult.auth, "prep.export")) {
    return NextResponse.json({ error: "missing_scope" }, { status: 403 });
  }

  if (await isRateLimited(admin, "library_export_token", authResult.auth.tokenId, 20, 60_000)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_schema" }, { status: 400 });
  }

  const { data: run } = await admin
    .from("dj_prep_runs")
    .select("id, event_id, device_id, employee_id")
    .eq("id", parsed.data.prepRunId)
    .maybeSingle();
  if (!run || run.device_id !== authResult.auth.deviceId) {
    return NextResponse.json({ error: "prep_run_not_found" }, { status: 404 });
  }
  if (run.employee_id !== authResult.auth.employeeId) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  await recordRateHit(admin, "library_export_token", authResult.auth.tokenId, 60_000);

  const selections = await buildExportSelections(admin, {
    id: run.id as string,
    event_id: run.event_id as string,
    device_id: run.device_id as string,
  });
  const exportId = await recordExport(admin, {
    prepRunId: parsed.data.prepRunId,
    format: parsed.data.format,
    name: parsed.data.name,
    selections,
    deviceId: authResult.auth.deviceId,
    tokenId: authResult.auth.tokenId,
  });

  return NextResponse.json({
    exportId,
    format: parsed.data.format,
    name: parsed.data.name,
    selections: selections.map((s) => ({
      relativePath: s.relativePath,
      driveId: s.driveId,
      volumeIdentityHash: s.volumeIdentityHash,
      isInternal: s.isInternal,
      title: s.title,
      artist: s.artist,
      durationMs: s.durationMs,
      mustPlay: s.mustPlay,
    })),
  });
}
