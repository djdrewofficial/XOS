/* Deploy-order safety for employees.preferred_language (migration 00250).
   Until the column exists, PostgREST errors on select — callers must retry
   without the column and treat language as English. */

import type { AppLocale } from "@/lib/locale";

type PgError = { message?: string; code?: string; details?: string; hint?: string } | null | undefined;

/** True when the error is (likely) "column preferred_language does not exist". */
export function isMissingPreferredLanguageError(error: PgError): boolean {
  if (!error) return false;
  const blob = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""} ${error.code ?? ""}`.toLowerCase();
  if (!blob) return false;
  // Postgres undefined_column
  if (error.code === "42703" && blob.includes("preferred_language")) return true;
  if (blob.includes("preferred_language") && (blob.includes("does not exist") || blob.includes("schema cache") || blob.includes("could not find"))) {
    return true;
  }
  return false;
}

export function preferredLanguageFromRow(
  row: { preferred_language?: string | null } | null | undefined,
): AppLocale {
  return row?.preferred_language === "es" ? "es" : "en";
}

type QueryResult<T> = { data: T | null; error: PgError };

/**
 * Run a select that includes preferred_language; on missing-column, run the
 * fallback select and attach preferred_language: 'en' on top-level rows.
 * Accepts any thenable (Supabase builders) — callers cast `data` as needed.
 */
export async function withPreferredLanguageFallback<T = unknown>(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  withLang: () => PromiseLike<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  withoutLang: () => PromiseLike<any>;
}): Promise<{ data: T | null; error: PgError; usedFallback: boolean }> {
  const first = (await opts.withLang()) as QueryResult<T>;
  if (!first.error) return { data: first.data, error: null, usedFallback: false };
  if (!isMissingPreferredLanguageError(first.error)) {
    return { data: first.data, error: first.error, usedFallback: false };
  }
  const second = (await opts.withoutLang()) as QueryResult<T>;
  if (second.error) return { data: second.data, error: second.error, usedFallback: true };
  return { data: patchPreferredLanguage(second.data) as T | null, error: null, usedFallback: true };
}

function patchPreferredLanguage(data: unknown): unknown {
  if (!data) return data;
  if (Array.isArray(data)) {
    return data.map((row) =>
      row && typeof row === "object"
        ? { ...(row as object), preferred_language: (row as { preferred_language?: string }).preferred_language ?? "en" }
        : row,
    );
  }
  if (typeof data === "object") {
    const row = data as { preferred_language?: string };
    return { ...row, preferred_language: row.preferred_language ?? "en" };
  }
  return data;
}
