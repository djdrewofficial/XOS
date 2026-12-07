import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authenticateLibraryDevice, bearerFromRequest, requireScope } from "@/lib/library/deviceAuth";
import { processIngestBatch } from "@/lib/library/ingest";
import { MAX_INGEST_BODY_BYTES } from "@/lib/library/shared";
import { clientIp, isRateLimited, recordRateHit } from "@/lib/rateLimit";

export const runtime = "nodejs";

const TOKEN_WINDOW_MS = 60_000;
const TOKEN_MAX = 30;
const IP_WINDOW_MS = 60_000;
const IP_MAX = 60;

export async function POST(req: Request) {
  const admin = createAdminClient();
  const raw = bearerFromRequest(req);
  const authResult = await authenticateLibraryDevice(admin, raw);
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }
  if (!requireScope(authResult.auth, "library.ingest")) {
    return NextResponse.json({ error: "missing_scope" }, { status: 403 });
  }

  const ip = clientIp(req) ?? "unknown";
  if (await isRateLimited(admin, "library_ingest_token", authResult.auth.tokenId, TOKEN_MAX, TOKEN_WINDOW_MS)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  if (await isRateLimited(admin, "library_ingest_ip", ip, IP_MAX, IP_WINDOW_MS)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (contentLength > MAX_INGEST_BODY_BYTES) {
    return NextResponse.json({ error: "body_too_large" }, { status: 413 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/") || contentType.includes("audio/")) {
    return NextResponse.json({ error: "audio_upload_rejected" }, { status: 415 });
  }

  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_INGEST_BODY_BYTES) {
      return NextResponse.json({ error: "body_too_large" }, { status: 413 });
    }
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  await recordRateHit(admin, "library_ingest_token", authResult.auth.tokenId, TOKEN_WINDOW_MS);
  await recordRateHit(admin, "library_ingest_ip", ip, IP_WINDOW_MS);

  const result = await processIngestBatch(admin, authResult.auth, body);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, issues: result.issues },
      { status: result.status },
    );
  }
  return NextResponse.json(result.result);
}
