/* Load staff message catalogs outside of next-intl (outbound email/SMS/push
   and pure unit tests). Keep keys in sync with messages/en.json + es.json.
   Uses readFileSync so Node's test runner (no JSON import attributes) works. */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LOCALE, parseAppLocale, type AppLocale } from "@/lib/locale";

type Catalog = Record<string, unknown>;

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function loadCatalog(locale: AppLocale): Catalog {
  return JSON.parse(readFileSync(join(root, `messages/${locale}.json`), "utf8")) as Catalog;
}

const catalogs: Record<AppLocale, Catalog> = {
  en: loadCatalog("en"),
  es: loadCatalog("es"),
};

export function getCatalog(locale: AppLocale | string | null | undefined): Catalog {
  return catalogs[parseAppLocale(locale)] ?? catalogs[DEFAULT_LOCALE];
}

/** Simple `{name}` interpolation (no ICU plurals). */
export function tMsg(
  locale: AppLocale | string | null | undefined,
  path: string,
  vars?: Record<string, string | number>,
): string {
  const cat = getCatalog(locale);
  const parts = path.split(".");
  let cur: unknown = cat;
  for (const p of parts) {
    if (cur && typeof cur === "object" && p in (cur as object)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      cur = undefined;
      break;
    }
  }
  let s = typeof cur === "string" ? cur : path;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.replaceAll(`{${k}}`, String(v));
    }
  }
  return s;
}

export function notificationCopy(
  locale: AppLocale | string | null | undefined,
  typeKey: string,
): { title: string; body: string } | null {
  const cat = getCatalog(locale);
  const notifications = cat.notifications as
    | Record<string, { title?: string; body?: string } | undefined>
    | undefined;
  const row = notifications?.[typeKey];
  if (!row?.title) return null;
  return { title: row.title, body: row.body ?? "" };
}

/** Flatten nested message objects to "a.b.c" keys (for parity tests). */
export function flattenMessageKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k === "_glossary") continue;
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      keys.push(...flattenMessageKeys(v as Record<string, unknown>, path));
    } else {
      keys.push(path);
    }
  }
  return keys.sort();
}
