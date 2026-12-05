import "server-only";

import { cookies } from "next/headers";
import {
  isAppLocale,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  type AppLocale,
} from "@/lib/locale";

/**
 * Internal helper — NOT a public server action. Only import from other
 * server modules / actions. Rejects anything that isn't en|es.
 */
export async function writeLocaleCookie(locale: AppLocale): Promise<void> {
  if (!isAppLocale(locale)) {
    throw new Error(`Invalid language: ${String(locale)}`);
  }
  const jar = await cookies();
  jar.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    httpOnly: false, // readable by client if needed; not a secret
  });
}
