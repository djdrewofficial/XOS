import { NextResponse } from "next/server";
import { resolveApiUser } from "@/lib/apiAuth";
import { resolveMusicPreviewUrl, type ProviderIssue } from "@/lib/musicPreview";

export const dynamic = "force-dynamic";

function logProviderIssues(issues: ProviderIssue[] | undefined): void {
  if (!issues?.length) return;
  for (const issue of issues) {
    // Concise throttling/error breadcrumb for Netlify function logs — no PII.
    console.warn(`[music/preview] ${issue.provider} status=${issue.status}`);
  }
}

/* Resolve a 30-second preview for a song via Apple's free iTunes Search API
   (no key), with a verified Deezer fallback for US-catalog gaps. Used when a
   provider didn't supply a preview_url (Spotify killed previews for new apps).
   Strict title+artist verification — never returns an unverified track.
   Any signed-in user. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const title = (searchParams.get("title") ?? "").trim();
  const artist = (searchParams.get("artist") ?? "").trim();
  if (!title) return NextResponse.json({ url: null });

  const { userId } = await resolveApiUser(request);
  if (!userId) return NextResponse.json({ url: null }, { status: 401 });

  try {
    const result = await resolveMusicPreviewUrl(title, artist || null);
    logProviderIssues(result.providerIssues);
    return NextResponse.json({ url: result.url });
  } catch {
    return NextResponse.json({ url: null });
  }
}
