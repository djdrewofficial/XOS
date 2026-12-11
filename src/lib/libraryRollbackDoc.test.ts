import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const drops = (sql: string) =>
  sql
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^drop (table|function)/i.test(l));

describe("00255 rollback", () => {
  it("the real-Postgres rollback test runs exactly the SQL documented in the README", () => {
    const readme = read("apps/library-scanner/README.md");
    const section = readme.slice(readme.indexOf("## Rollback"));
    const documented = drops(section.slice(0, section.indexOf("```", section.indexOf("```sql") + 6)));
    assert.ok(documented.length >= 15);
    assert.deepEqual(drops(read("scripts/pg-replay/tests/00255_rollback.sql")), documented);
  });
});
