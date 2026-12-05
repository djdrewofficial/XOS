/* Staff language preference helpers.
   Preferred language is stored on employees.preferred_language ('en' | 'es').
   Resolution order for the signed-in UI: employee preference → cookie →
   Accept-Language → English. Formatters use BCP-47 tags en-US / es-US with
   America/New_York for staff-facing dates and times. */

export const APP_LOCALES = ["en", "es"] as const;
export type AppLocale = (typeof APP_LOCALES)[number];

export const DEFAULT_LOCALE: AppLocale = "en";
/** Cookie used for pre-login screens and as a fallback after sign-in. */
export const LOCALE_COOKIE = "xos_locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year
export const STAFF_TZ = "America/New_York";

export function isAppLocale(value: unknown): value is AppLocale {
  return value === "en" || value === "es";
}

/** Normalize any string to an AppLocale (unknown → default). */
export function parseAppLocale(value: unknown): AppLocale {
  if (typeof value !== "string") return DEFAULT_LOCALE;
  const v = value.trim().toLowerCase();
  if (v === "es" || v.startsWith("es-") || v.startsWith("es_")) return "es";
  if (v === "en" || v.startsWith("en-") || v.startsWith("en_")) return "en";
  return DEFAULT_LOCALE;
}

/** BCP-47 tag for Intl formatters (USD money + South Florida Spanish). */
export function bcp47(locale: AppLocale | string | null | undefined): string {
  return parseAppLocale(locale) === "es" ? "es-US" : "en-US";
}

/** Pick the best AppLocale from an Accept-Language header value. */
export function localeFromAcceptLanguage(header: string | null | undefined): AppLocale {
  if (!header) return DEFAULT_LOCALE;
  // e.g. "es-US,es;q=0.9,en;q=0.8"
  const parts = header.split(",").map((raw) => {
    const [tag, ...params] = raw.trim().split(";");
    let q = 1;
    for (const p of params) {
      const m = /q\s*=\s*([0-9.]+)/i.exec(p);
      if (m) q = Number(m[1]) || 0;
    }
    return { tag: (tag ?? "").trim().toLowerCase(), q };
  });
  parts.sort((a, b) => b.q - a.q);
  for (const { tag } of parts) {
    if (!tag || tag === "*") continue;
    if (tag === "es" || tag.startsWith("es-") || tag.startsWith("es_")) return "es";
    if (tag === "en" || tag.startsWith("en-") || tag.startsWith("en_")) return "en";
  }
  return DEFAULT_LOCALE;
}

/**
 * Resolve UI locale from the documented priority list.
 * Pass whatever is available; missing pieces are skipped.
 */
export function resolveLocale(opts: {
  preferredLanguage?: string | null;
  cookie?: string | null;
  acceptLanguage?: string | null;
}): AppLocale {
  if (isAppLocale(opts.preferredLanguage)) return opts.preferredLanguage;
  if (opts.preferredLanguage) {
    const parsed = parseAppLocale(opts.preferredLanguage);
    // Only trust explicit en/es from DB; garbage → keep looking.
    if (opts.preferredLanguage === "en" || opts.preferredLanguage === "es") return parsed;
  }
  if (isAppLocale(opts.cookie)) return opts.cookie;
  if (opts.cookie) {
    const c = parseAppLocale(opts.cookie);
    if (opts.cookie === "en" || opts.cookie === "es") return c;
  }
  return localeFromAcceptLanguage(opts.acceptLanguage ?? null);
}

export function moneyLocale(
  n: number | null | undefined,
  locale: AppLocale | string = DEFAULT_LOCALE,
): string {
  return (n ?? 0).toLocaleString(bcp47(locale), { style: "currency", currency: "USD" });
}

export function formatLongDate(
  isoDate: string,
  locale: AppLocale | string = DEFAULT_LOCALE,
  timeZone: string = "UTC",
): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString(bcp47(locale), {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatShortDate(
  isoDate: string,
  locale: AppLocale | string = DEFAULT_LOCALE,
): string {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString(bcp47(locale), {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatClockTimeLocale(
  iso: string | null | undefined,
  locale: AppLocale | string = DEFAULT_LOCALE,
  timeZone: string = STAFF_TZ,
): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(bcp47(locale), {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatTimeOfDay(
  t: string | null | undefined,
  locale: AppLocale | string = DEFAULT_LOCALE,
): string {
  if (!t) return "";
  const d = new Date(`1970-01-01T${t}`);
  if (Number.isNaN(d.getTime())) return t.slice(0, 5);
  return d.toLocaleTimeString(bcp47(locale), { hour: "numeric", minute: "2-digit" });
}

export function formatMonthLabel(
  key: string,
  locale: AppLocale | string = DEFAULT_LOCALE,
): string {
  const [y, m] = key.split("-");
  if (!y || !m) return key;
  const d = new Date(Date.UTC(Number(y), Number(m) - 1, 1));
  return d.toLocaleDateString(bcp47(locale), { month: "long", year: "numeric", timeZone: "UTC" });
}
