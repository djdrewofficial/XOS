import { NextResponse } from "next/server";
import { reconcileStaleImpersonation } from "@/lib/impersonationServer";

export const runtime = "nodejs";

/** End a stale login-as (expired/missing snap while still the target session).
    Middleware sends the browser here instead of running the employee MFA gate. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const result = await reconcileStaleImpersonation();
  const dest = new URL("/", url.origin);
  if (result && !result.ok) {
    dest.pathname = "/login";
    dest.searchParams.set("impersonation", "ended");
  } else if (result?.ok) {
    dest.searchParams.set("impersonation", "expired");
  }
  return NextResponse.redirect(dest);
}
