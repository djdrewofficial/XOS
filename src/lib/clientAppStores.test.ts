import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ANDROID_APP_COMING_SOON,
  XPRESS_ANDROID_PLAY_STORE_URL,
  XPRESS_IOS_APP_STORE_URL,
  defaultOutboundStoreUrl,
  detectClientStoreDevice,
  expectedPlayStoreUrl,
  storeCtaForDevice,
  storeCtaForUserAgent,
} from "./clientAppStores.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

const IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const VIBO_APPLE = "https://apps.apple.com/us/app/vibo-2-0/id1523045467";
const VIBO_PLAY = "https://play.google.com/store/apps/details?id=com.vibodj&hl=en_US";
const SAMPLE_PLAY = expectedPlayStoreUrl();

describe("clientAppStores config", () => {
  it("points iOS at the Xpress App Store listing and keeps Play unset", () => {
    assert.equal(XPRESS_IOS_APP_STORE_URL, "https://apps.apple.com/us/app/xpress-entertainment/id6788780432");
    assert.equal(XPRESS_ANDROID_PLAY_STORE_URL, null);
    assert.match(SAMPLE_PLAY, /com\.xpressentertainment\.client/);
    assert.doesNotMatch(XPRESS_IOS_APP_STORE_URL, /vibo/i);
  });
});

describe("detectClientStoreDevice", () => {
  it("classifies iOS, Android, and desktop user agents", () => {
    assert.equal(detectClientStoreDevice(IOS_UA), "ios");
    assert.equal(detectClientStoreDevice(ANDROID_UA), "android");
    assert.equal(detectClientStoreDevice(DESKTOP_UA), "desktop");
    assert.equal(detectClientStoreDevice(null), "desktop");
    assert.equal(detectClientStoreDevice(""), "desktop");
  });
});

describe("storeCtaForUserAgent", () => {
  it("links iOS visitors to the Xpress App Store", () => {
    const cta = storeCtaForUserAgent(IOS_UA);
    assert.equal(cta.kind, "link");
    if (cta.kind === "link") {
      assert.equal(cta.url, XPRESS_IOS_APP_STORE_URL);
      assert.equal(cta.label, "Get the app");
      assert.doesNotMatch(cta.url, /vibo/i);
    }
  });

  it("shows Android coming soon with no Play URL and no Vibo link", () => {
    const cta = storeCtaForUserAgent(ANDROID_UA);
    assert.equal(cta.kind, "coming_soon");
    if (cta.kind === "coming_soon") {
      assert.equal(cta.message, ANDROID_APP_COMING_SOON);
      assert.equal(cta.message.includes("Vibo"), false);
    }
    assert.equal(XPRESS_ANDROID_PLAY_STORE_URL, null);
  });

  it("links desktop visitors to the Xpress App Store", () => {
    const cta = storeCtaForUserAgent(DESKTOP_UA);
    assert.equal(cta.kind, "link");
    if (cta.kind === "link") {
      assert.equal(cta.url, XPRESS_IOS_APP_STORE_URL);
      assert.doesNotMatch(cta.url, /vibo/i);
    }
  });

  it("links Android visitors to Play when a Play URL is configured", () => {
    const cta = storeCtaForDevice("android", SAMPLE_PLAY);
    assert.equal(cta.kind, "link");
    if (cta.kind === "link") {
      assert.equal(cta.url, SAMPLE_PLAY);
      assert.match(cta.url, /com\.xpressentertainment\.client/);
      assert.doesNotMatch(cta.url, /vibodj|vibo-2-0/i);
    }
  });

  it("treats blank Play URL as unset", () => {
    assert.equal(storeCtaForDevice("android", "   ").kind, "coming_soon");
    assert.equal(storeCtaForDevice("android", "").kind, "coming_soon");
  });
});

describe("defaultOutboundStoreUrl", () => {
  it("uses the Xpress App Store, with optional env override", () => {
    assert.equal(defaultOutboundStoreUrl(), XPRESS_IOS_APP_STORE_URL);
    assert.equal(
      defaultOutboundStoreUrl("  https://testflight.apple.com/join/abc  "),
      "https://testflight.apple.com/join/abc",
    );
    assert.equal(defaultOutboundStoreUrl("javascript:alert(1)"), XPRESS_IOS_APP_STORE_URL);
  });
});

describe("join page store CTAs", () => {
  it("renders from clientAppStores and contains no Vibo app store URL", () => {
    const page = readFileSync(join(root, "src/app/j/[token]/page.tsx"), "utf8");
    assert.match(page, /storeCtaForUserAgent/);
    assert.match(page, /headers/);
    assert.match(page, /storeCta\.label/);
    assert.match(page, /storeCta\.message/);
    assert.match(page, /Android app coming soon|You can keep using this page/);
    assert.doesNotMatch(page, /vibo-2-0|id1523045467|com\.vibodj|vibo_ios_url|vibo_android_url/);
    assert.equal(page.includes(VIBO_APPLE), false);
    assert.equal(page.includes(VIBO_PLAY), false);
    assert.equal(page.includes("\u2014"), false);
  });

  it("stops reading Vibo store URLs for outbound appUrl helpers", () => {
    const server = readFileSync(join(root, "src/lib/eventAccessServer.ts"), "utf8");
    assert.match(server, /defaultOutboundStoreUrl/);
    assert.doesNotMatch(server, /vibo_ios_url|vibo_android_url|vibo_web_url|pickAppUrl/);
  });
});
