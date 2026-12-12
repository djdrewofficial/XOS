import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maskJoinLink } from "./joinLinks.ts";

describe("maskJoinLink", () => {
  it("keeps the host and the last characters only", () => {
    const url = "https://app.xpressdjs.com/join/9f3c2a7b1e5d4c88";
    const masked = maskJoinLink(url);
    assert.equal(masked, "app.xpressdjs.com/…4c88");
    assert.ok(!masked.includes("9f3c2a7b1e5d"));
  });

  it("never echoes a full unparseable value", () => {
    assert.equal(maskJoinLink("not-a-url-abcdef123"), "…f123");
    assert.equal(maskJoinLink("abc"), "…");
  });

  it("returns empty for an empty link", () => {
    assert.equal(maskJoinLink(""), "");
    assert.equal(maskJoinLink("   "), "");
  });
});
