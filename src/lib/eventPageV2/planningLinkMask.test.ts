import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { maskJoinLink } from "./joinLinks.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const card = readFileSync(join(root, "src/components/event-v2/PlanningAppAccessCard.tsx"), "utf8");
const tab = readFileSync(join(root, "src/components/event-v2/EventPlanningTab.tsx"), "utf8");
const page = readFileSync(join(root, "src/app/(app)/events/[id]/page.tsx"), "utf8");

describe("Planning tab join link masking", () => {
  it("maskJoinLink never returns the full path token", () => {
    const full = "https://app.xpressdjs.com/j/supersecrettokenvalue99";
    const masked = maskJoinLink(full);
    assert.ok(!masked.includes("supersecrettokenvalue"));
    assert.ok(masked.includes("…"));
  });

  it("PlanningAppAccessCard only receives masked strings, not JoinLinkCard.url", () => {
    assert.match(card, /maskedLinks: MaskedJoinLink/);
    assert.doesNotMatch(card, /links:\s*JoinLinkCard/);
    assert.match(card, /copyAppJoinLink/);
    // Full URL from copy/reset must not be written into rendered children.
    assert.doesNotMatch(card, /\{result\.url\}/);
    assert.doesNotMatch(card, /children:\s*result\.url/);
  });

  it("event page maps join links through maskJoinLink before the Planning tab", () => {
    assert.match(page, /maskedLinks:\s*joinLinkState\.links\.map/);
    assert.match(page, /masked:\s*maskJoinLink\(l\.url\)/);
    assert.match(page, /EventPlanningTab/);
    assert.doesNotMatch(tab, /link\.url|links=\{joinLink/);
  });
});
