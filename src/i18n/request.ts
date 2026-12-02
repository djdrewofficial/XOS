import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  isAppLocale,
  localeFromAcceptLanguage,
  type AppLocale,
} from "@/lib/locale";

async function loadMessages(locale: AppLocale) {
  switch (locale) {
    case "es":
      return (await import("../../messages/es.json")).default;
    case "en":
    default:
      return (await import("../../messages/en.json")).default;
  }
}

/** Prefer the signed-in employee's DB language, then cookie, then Accept-Language. */
async function preferredFromSession(): Promise<AppLocale | null> {
  try {
    // Lazy import so unit tests that don't boot Next can still import locale helpers.
    const { getMe } = await import("@/lib/auth");
    const me = await getMe();
    if (me?.preferredLanguage && isAppLocale(me.preferredLanguage)) {
      return me.preferredLanguage;
    }
  } catch {
    // Not signed in / auth unavailable during this request.
  }
  return null;
}

async function resolveRequestLocale(): Promise<AppLocale> {
  const fromSession = await preferredFromSession();
  if (fromSession) return fromSession;

  const jar = await cookies();
  const fromCookie = jar.get(LOCALE_COOKIE)?.value;
  if (isAppLocale(fromCookie)) return fromCookie;

  const h = await headers();
  return localeFromAcceptLanguage(h.get("accept-language")) || DEFAULT_LOCALE;
}

export default getRequestConfig(async () => {
  const locale = await resolveRequestLocale();
  return {
    locale,
    messages: await loadMessages(locale),
  };
});
