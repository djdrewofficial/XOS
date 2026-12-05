import type { SupabaseClient } from "@supabase/supabase-js";

/** Fields we always record when a package catalog row changes. */
export const PACKAGE_AUDIT_MONEY_FIELDS = [
  "overtime_hourly",
  "overtime_half_hourly",
] as const;

export type PackageAuditMoneyField = (typeof PACKAGE_AUDIT_MONEY_FIELDS)[number];

function formatAuditValue(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const asNum = typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (Number.isFinite(asNum)) return String(asNum);
  const s = String(value).trim();
  return s === "" ? null : s;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  const na = typeof a === "number" || (typeof a === "string" && a !== "" && Number.isFinite(Number(a))) ? Number(a) : null;
  const nb = typeof b === "number" || (typeof b === "string" && b !== "" && Number.isFinite(Number(b))) ? Number(b) : null;
  if (na != null && nb != null) return na === nb;
  return formatAuditValue(a) === formatAuditValue(b);
}

/** Insert one package_audit_log row per changed field. No-op when nothing changed. */
export async function logPackageFieldChanges(
  supabase: SupabaseClient,
  packageId: string,
  actor: string,
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  fields: readonly string[] = PACKAGE_AUDIT_MONEY_FIELDS,
): Promise<void> {
  if (!before || !after) return;
  const rows = fields.flatMap((field) => {
    const oldRaw = before[field];
    const newRaw = after[field];
    if (valuesEqual(oldRaw, newRaw)) return [];
    return [
      {
        package_id: packageId,
        actor: actor.trim() || "system",
        field,
        old_value: formatAuditValue(oldRaw),
        new_value: formatAuditValue(newRaw),
      },
    ];
  });
  if (!rows.length) return;
  const { error } = await supabase.from("package_audit_log").insert(rows);
  // pre-migration safety: table may not exist yet in a lagging env
  if (error && !/could not find|does not exist|schema cache/i.test(error.message)) {
    throw new Error(error.message);
  }
}

/** Parse a form/MCP money value; reject negatives and non-finite input. */
export function nonNegativeMoney(raw: unknown, label: string): number {
  if (raw == null || raw === "") return 0;
  const n = typeof raw === "number" ? raw : parseFloat(String(raw));
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number.`);
  if (n < 0) throw new Error(`${label} cannot be negative.`);
  return n;
}
