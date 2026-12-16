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
  detectClientStoreDeviceFromHeaders,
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

const IPADOS_DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const IPAD_UA =
  "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const ANDROID_TABLET_UA =
  "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const ANDROID_DESKTOP_MODE_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const INSTAGRAM_IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 307.0.0.34.111 (iPhone15,2; iOS 17_1; en_US; en; scale=3.00; 1179x2556; 532277100)";
const INSTAGRAM_ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.6045.163 Mobile Safari/537.36 Instagram 307.0.0.34.111 Android (34/14; 480dpi; 1080x2340; samsung; SM-S918B; dm3q; qcom; en_US; 532277100)";
const FACEBOOK_IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/441.0.0.33.113;FBBV/541373426;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]";
const FACEBOOK_ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.5993.111 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/439.0.0.29.119;]";

const VIBO_APPLE = "https://apps.apple.com/us/app/vibo-2-0/id1523045467";
const VIBO_PLAY = "https://play.google.com/store/apps/details?id=com.vibodj&hl=en_US";
const SAMPLE_PLAY = expectedPlayStoreUrl();

describe("clientAppStores config", () => {
  it("points iOS and Android at the live Xpress store listings", () => {
    assert.equal(XPRESS_IOS_APP_STORE_URL, "https://apps.apple.com/us/app/xpress-entertainment/id6788780432");
    assert.equal(XPRESS_ANDROID_PLAY_STORE_URL, SAMPLE_PLAY);
    assert.equal(
      XPRESS_ANDROID_PLAY_STORE_URL,
      "https://play.google.com/store/apps/details?id=com.xpressentertainment.client",
    );
    assert.match(SAMPLE_PLAY, /com\.xpressentertainment\.client/);
    assert.doesNotMatch(XPRESS_IOS_APP_STORE_URL, /vibo/i);
    assert.doesNotMatch(XPRESS_ANDROID_PLAY_STORE_URL ?? "", /vibo/i);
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

describe("device detection edge cases", () => {
  it("sends iPhone and iPad in-app browsers to iOS", () => {
    for (const ua of [IPAD_UA, INSTAGRAM_IOS_UA, FACEBOOK_IOS_UA]) {
      assert.equal(detectClientStoreDevice(ua), "ios", ua);
      const cta = storeCtaForUserAgent(ua);
      assert.equal(cta.kind === "link" && cta.url, XPRESS_IOS_APP_STORE_URL);
    }
  });

  it("gives iPadOS desktop mode (Mac UA) the App Store link", () => {
    assert.equal(detectClientStoreDevice(IPADOS_DESKTOP_UA), "desktop");
    const cta = storeCtaForUserAgent(IPADOS_DESKTOP_UA);
    assert.equal(cta.kind === "link" && cta.url, XPRESS_IOS_APP_STORE_URL);
  });

  it("treats Android tablets and Android in-app browsers as Android", () => {
    for (const ua of [ANDROID_TABLET_UA, INSTAGRAM_ANDROID_UA, FACEBOOK_ANDROID_UA]) {
      assert.equal(detectClientStoreDevice(ua), "android", ua);
      const cta = storeCtaForUserAgent(ua);
      assert.equal(cta.kind === "link" && cta.url, SAMPLE_PLAY, ua);
      assert.equal(storeCtaForUserAgent(ua, null).kind, "coming_soon", ua);
    }
  });

  it("uses Sec-CH-UA-Platform for Android Chrome in desktop-site mode", () => {
    assert.equal(detectClientStoreDevice(ANDROID_DESKTOP_MODE_UA), "desktop");
    assert.equal(detectClientStoreDevice(ANDROID_DESKTOP_MODE_UA, '"Android"'), "android");
    assert.equal(detectClientStoreDevice(DESKTOP_UA, '"macOS"'), "desktop");
    assert.equal(detectClientStoreDevice(null, '"Android"'), "android");
    const cta = storeCtaForUserAgent(ANDROID_DESKTOP_MODE_UA, undefined, '"Android"');
    assert.equal(cta.kind === "link" && cta.url, SAMPLE_PLAY);
    assert.equal(storeCtaForUserAgent(ANDROID_DESKTOP_MODE_UA, null, '"Android"').kind, "coming_soon");
  });

  it("falls back to the App Store link when the UA is missing", () => {
    const cta = storeCtaForUserAgent(undefined);
    assert.equal(cta.kind === "link" && cta.url, XPRESS_IOS_APP_STORE_URL);
  });

  it("reads UA and platform hint from request headers", () => {
    const hdrs = (h: Record<string, string>) => new Headers(h);
    assert.equal(detectClientStoreDeviceFromHeaders(hdrs({ "user-agent": IOS_UA })), "ios");
    assert.equal(detectClientStoreDeviceFromHeaders(hdrs({ "user-agent": ANDROID_UA })), "android");
    assert.equal(
      detectClientStoreDeviceFromHeaders(hdrs({ "user-agent": ANDROID_DESKTOP_MODE_UA, "sec-ch-ua-platform": '"Android"' })),
      "android",
    );
    assert.equal(detectClientStoreDeviceFromHeaders(hdrs({})), "desktop");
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

  it("links Android visitors to the live Play listing with no Vibo link", () => {
    const cta = storeCtaForUserAgent(ANDROID_UA);
    assert.equal(cta.kind, "link");
    if (cta.kind === "link") {
      assert.equal(cta.url, SAMPLE_PLAY);
      assert.equal(cta.label, "Get the app");
      assert.match(cta.url, /com\.xpressentertainment\.client/);
      assert.doesNotMatch(cta.url, /vibodj|vibo-2-0|vibo/i);
    }
  });

  it("shows Android coming soon when Play URL is explicitly unset", () => {
    const cta = storeCtaForUserAgent(ANDROID_UA, null);
    assert.equal(cta.kind, "coming_soon");
    if (cta.kind === "coming_soon") {
      assert.equal(cta.message, ANDROID_APP_COMING_SOON);
      assert.equal(cta.message.includes("Vibo"), false);
    }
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
    assert.match(page, /detectClientStoreDeviceFromHeaders\(hdrs\)/);
    assert.match(page, /storeCtaForDevice/);
    assert.match(page, /force-dynamic/);
    assert.doesNotMatch(page, /use client/);
    assert.match(page, /GetTheAppButton/);
    assert.match(page, /storeCta\.label/);
    assert.match(page, /storeCta\.message/);
    assert.match(page, /Android app coming soon|You can keep using this page/);
    assert.match(page, /CopyLinkButton/);
    assert.match(page, /link\.code/);
    assert.doesNotMatch(page, /vibo-2-0|id1523045467|com\.vibodj|vibo_ios_url|vibo_android_url/);
    assert.equal(page.includes(VIBO_APPLE), false);
    assert.equal(page.includes(VIBO_PLAY), false);
    assert.equal(page.includes("\u2014"), false);
  });

  it("Get the app copies the full join URL before opening the store", () => {
    const getApp = readFileSync(join(root, "src/app/j/[token]/GetTheAppButton.tsx"), "utf8");
    const page = readFileSync(join(root, "src/app/j/[token]/page.tsx"), "utf8");
    assert.match(page, /joinUrl=\{link\.pageUrl\}/);
    assert.match(page, /storeUrl=\{storeCta\.url\}/);
    assert.match(getApp, /copyTextToClipboardSync\(joinUrl\)/);
    assert.match(getApp, /navigator\.clipboard\.writeText\(joinUrl\)/);
    assert.match(getApp, /Link copied\. After installing, open the app and tap Paste to join your event\./);
    assert.match(getApp, /location\.assign\(storeUrl\)/);
  });

  it("stops reading Vibo store URLs for outbound appUrl helpers", () => {
    const server = readFileSync(join(root, "src/lib/eventAccessServer.ts"), "utf8");
    assert.match(server, /defaultOutboundStoreUrl/);
    assert.doesNotMatch(server, /vibo_ios_url|vibo_android_url|vibo_web_url|pickAppUrl/);
  });
});

describe("other client-facing store links", () => {
  const banned = /vibo-2-0|id1523045467|com\.vibodj|vibo_ios_url|vibo_android_url|vibo_web_url/;

  it("planning page download CTAs come from clientAppStores", () => {
    const page = readFileSync(join(root, "src/app/vibo/[token]/page.tsx"), "utf8");
    const cta = readFileSync(join(root, "src/components/ViboDownload.tsx"), "utf8");
    assert.match(page, /detectClientStoreDeviceFromHeaders\(hdrs\)/);
    assert.doesNotMatch(page, banned);
    assert.match(cta, /storeCtaForDevice/);
    assert.doesNotMatch(cta, /use client/);
    assert.doesNotMatch(cta, banned);
  });

  it("client account invites use the Xpress store config", () => {
    const accounts = readFileSync(join(root, "src/lib/accounts.ts"), "utf8");
    assert.match(accounts, /XPRESS_IOS_APP_STORE_URL/);
    assert.match(accounts, /XPRESS_ANDROID_PLAY_STORE_URL/);
    assert.doesNotMatch(accounts, banned);
  });

  it("join link details no longer carry a store URL", () => {
    const server = readFileSync(join(root, "src/lib/eventAccessServer.ts"), "utf8");
    assert.doesNotMatch(server, /storeUrl/);
  });
});
