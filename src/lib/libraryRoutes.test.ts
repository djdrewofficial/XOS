import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { accessAtLeast, defaultAccess, moduleForPath } from "./permissions.ts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("Mac pairing page is reachable by DJs", () => {
  it("DJs (employee tier) have no Settings access, so pairing cannot live under /settings", () => {
    assert.equal(moduleForPath("/settings/library"), "settings");
    assert.equal(accessAtLeast(defaultAccess("employee", "settings"), "view"), false);
  });

  it("/account/library is not module-gated", () => {
    assert.equal(moduleForPath("/account/library"), null);
  });

  it("the account page does not demand a module and is linked from the account tabs", () => {
    const page = read("src/app/(app)/account/library/page.tsx");
    assert.doesNotMatch(page, /requireModule\(/);
    assert.match(read("src/app/(app)/account/AccountNav.tsx"), /\/account\/library/);
  });

  it("old /settings/library URL redirects and nothing links to it", () => {
    assert.match(read("src/app/(app)/settings/library/page.tsx"), /redirect\("\/account\/library"\)/);
    assert.equal(existsSync(join(process.cwd(), "src/app/(app)/settings/library/actions.ts")), false);
    for (const f of [
      "src/components/prep/PrepBoard.tsx",
      "src/app/(app)/prep/[eventId]/page.tsx",
      "src/components/Sidebar.tsx",
      "src/components/prep/LibraryPairingPanel.tsx",
      "src/components/prep/LibraryDevicesList.tsx",
    ]) {
      assert.doesNotMatch(read(f), /settings\/library/, f);
    }
  });
});
