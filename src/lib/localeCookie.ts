"use server";

import { cookies } from "next/headers";
import {
  isAppLocale,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  type AppLocale,
} from "@/lib/locale";

/** Persist the staff language cookie so pre-login + next request pick it up. */
export async function setLocaleCookie(locale: AppLocale): Promise<void> {
  if (!isAppLocale(locale)) return;
  const jar = await cookies();
  jar.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    httpOnly: false, // readable by client if we ever need it; not a secret
  });
}
