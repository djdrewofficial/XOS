import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("client phone display surfaces", () => {
  it("EventsGrid formats client_cell at render time", () => {
    const src = read("src/components/EventsGrid.tsx");
    assert.match(src, /displayPhone/);
    assert.match(src, /c\.id === "client_cell"/);
  });

  it("clients list and day cards format phones for display", () => {
    assert.match(read("src/app/(app)/clients/page.tsx"), /displayPhone\(c\.cell_phone\)/);
    assert.match(read("src/lib/dayEvents.ts"), /displayPhone\(e\.client\.cell_phone\)/);
  });
});
