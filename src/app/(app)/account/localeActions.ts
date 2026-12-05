"use server";

import { getMe } from "@/lib/auth";
import { writeLocaleCookie } from "@/lib/localeCookie";

/**
 * After login (or any time the session is ready), stamp the locale cookie from
 * the signed-in employee's preferred_language. Does not accept a client-supplied
 * language — only the DB value — so it can't be abused to set arbitrary cookies.
 */
export async function syncMyLocaleCookie(): Promise<{ ok: true; locale: "en" | "es" } | { ok: false }> {
  const me = await getMe();
  if (!me || me.accountType !== "staff") return { ok: false };
  const locale = me.preferredLanguage === "es" ? "es" : "en";
  await writeLocaleCookie(locale);
  return { ok: true, locale };
}
