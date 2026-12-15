import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isOpenAIConfigured } from "@/lib/openai";
import { runAssistant } from "@/lib/assistant";
import { ASSISTANT_CONTACT_BLOCKED, assistantTextHasDirectContact } from "@/lib/aiConsent";

export const dynamic = "force-dynamic";

/* XOS Assistant chat for the mobile app. Authenticates with the user's Supabase
   access token (Bearer header) instead of cookies — exempted from the cookie
   login-wall in middleware, verifies the token itself. Master Admin only while
   the assistant is in training. (Web top-bar chat was removed; mobile keeps this route.) */
export async function POST(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Anon-key client carrying the user's JWT — RLS-authenticated, like the web session.
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const userId = userData.user.id;

  // Same RBAC as the web (getMobileMe) — never treat a missing employee row as
  // master_admin except for the configured OWNER_EMAILS break-glass (M4).
  const { getMobileMe } = await import("@/lib/auth");
  const me = await getMobileMe(supabase, token);
  if (!me || me.accountType !== "staff" || me.role !== "master_admin") {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }
  const { staffSessionHasMfa } = await import("@/lib/staffMfaSession");
  const mfa = await staffSessionHasMfa({
    supabase,
    accessToken: token,
    userId: me.userId,
    role: me.role,
  });
  if (!mfa.ok) {
    return NextResponse.json({ error: "Two-factor sign-in required", code: "mfa_required" }, { status: 403 });
  }

  if (!isOpenAIConfigured()) {
    return NextResponse.json({ error: "The assistant isn't configured yet." }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as { messages?: { role?: string; content?: string }[] };
  const incoming = (body.messages ?? []).filter((m) => m && typeof m.content === "string");
  if (!incoming.length) return NextResponse.json({ error: "No message." }, { status: 400 });
  if (incoming.some((message) => message.role !== "assistant" && assistantTextHasDirectContact(String(message.content ?? "")))) {
    return NextResponse.json({ error: ASSISTANT_CONTACT_BLOCKED }, { status: 400 });
  }

  try {
    const reply = await runAssistant(supabase, incoming);
    return NextResponse.json({ reply });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Assistant error." }, { status: 502 });
  }
}
