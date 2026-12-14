import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const sql = readFileSync(
  join(root, "supabase/migrations/00266_package_name_client_facing.sql"),
  "utf8",
);

describe("migration 00266 package_name client_facing_name", () => {
  it("patches render_merge_tags in place (does not recreate the whole function)", () => {
    assert.match(sql, /pg_get_functiondef\('public\.render_merge_tags\(uuid,text\)'/);
    assert.doesNotMatch(sql, /create or replace function public\.render_merge_tags/i);
  });

  it("resolves <package_name> via coalesce(nullif(client_facing_name, ''), name)", () => {
    assert.match(
      sql,
      /xos_html_escape\(coalesce\(nullif\(p\.client_facing_name, ''\), p\.name\)\)/,
    );
    assert.match(sql, /replace\(out_text, '<package_name>', xos_html_escape\(p\.name\)\)/);
  });
});
