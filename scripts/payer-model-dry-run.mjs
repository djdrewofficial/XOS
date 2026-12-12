#!/usr/bin/env node
/**
 * Read-only dry-run for the Who pays backfill.
 *
 * Prefers the Settings → Billing partners page (admin) after migration 00261.
 * CLI option when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set:
 *   node scripts/payer-model-dry-run.mjs
 *
 * Writes nothing. Prints section counts and per-event rows.
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const { data, error } = await supabase.rpc("payer_model_dry_run");
if (error) {
  console.error(error.message);
  process.exit(1);
}
const rows = data ?? [];
const counts = {};
for (const r of rows) counts[r.section] = (counts[r.section] ?? 0) + 1;
console.log("Dry-run counts:");
for (const [k, v] of Object.entries(counts).sort()) console.log(`  ${k}: ${v}`);
console.log(`\nTotal rows: ${rows.length}`);
console.log("\nFirst 30 rows:");
for (const r of rows.slice(0, 30)) {
  console.log(
    `  [${r.section}] ${r.event_name ?? r.event_id} — ${r.detail}` +
      (r.proposed_payer ? ` → ${r.proposed_payer}` : "") +
      (r.amount != null ? ` ($${r.amount})` : ""),
  );
}
