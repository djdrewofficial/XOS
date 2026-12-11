import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultSignatureConfig, renderSignatureHtml } from "./emailSignature.ts";

describe("email signature", () => {
  it("joins contact lines with a real middle dot, not an HTML entity", () => {
    const html = renderSignatureHtml({
      ...defaultSignatureConfig,
      showWebsite: true,
      showEmail: true,
      showPhone: true,
      phone: "954-233-0698",
      showSocial: true,
      instagram: "https://instagram.com/xpress",
      tiktok: "https://tiktok.com/@xpress",
    });
    assert.match(html, / · /);
    assert.doesNotMatch(html, /&middot;/i);
    assert.doesNotMatch(html, /&nbsp;/i);
  });
});
