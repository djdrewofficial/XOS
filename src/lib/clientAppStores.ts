/** Official client-app store listings for couple-facing CTAs.
    Android visitors get the live Play Store link; iOS and desktop get the
    App Store. No Netlify env var required. */

import { CLIENT_ANDROID_PACKAGE_NAME } from "@/lib/clientApp";

/** iPhone App Store listing for Xpress Entertainment / Xpress DJs App. */
export const XPRESS_IOS_APP_STORE_URL =
  "https://apps.apple.com/us/app/xpress-entertainment/id6788780432";

/**
 * Google Play listing for the client app (live on Google Play).
 * Built from CLIENT_ANDROID_PACKAGE_NAME.
 */
export const XPRESS_ANDROID_PLAY_STORE_URL: string =
  `https://play.google.com/store/apps/details?id=${CLIENT_ANDROID_PACKAGE_NAME}`;

export type ClientStoreDevice = "ios" | "android" | "desktop";

/** Live store CTA (App Store or Play). What storeCtaForDevice always returns. */
export type ClientStoreLinkCta = { kind: "link"; url: string; label: string };

/**
 * Store CTA for couple-facing pages. Always a link at runtime (Play is live).
 * The `coming_soon` variant is unused and kept only so /welcome (owned by an
 * open PR) still typechecks until that page drops the dead branch.
 */
export type ClientStoreCta = ClientStoreLinkCta | { kind: "coming_soon"; message: string };

/** Detect device class from a User-Agent string, with the optional
    Sec-CH-UA-Platform hint as a fallback. iPadOS in desktop mode reports a Mac
    UA and lands on "desktop", which also gets the App Store link. Android Chrome
    in "desktop site" mode sends a Linux UA but still sends platform "Android". */
export function detectClientStoreDevice(
  userAgent: string | null | undefined,
  platformHint?: string | null,
): ClientStoreDevice {
  const ua = userAgent ?? "";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android|harmonyos/i.test(ua)) return "android";
  const platform = (platformHint ?? "").replace(/"/g, "").trim().toLowerCase();
  if (platform === "ios") return "ios";
  if (platform === "android") return "android";
  return "desktop";
}

/** Read the device class from request headers (UA + Sec-CH-UA-Platform). */
export function detectClientStoreDeviceFromHeaders(hdrs: { get(name: string): string | null }): ClientStoreDevice {
  return detectClientStoreDevice(hdrs.get("user-agent"), hdrs.get("sec-ch-ua-platform"));
}

/**
 * Pick the "Get the app" CTA for a visitor.
 * iOS and desktop → App Store. Android → Play Store.
 * Optional `playUrl` lets tests inject a Play listing without mutating the constant.
 */
export function storeCtaForDevice(
  device: ClientStoreDevice,
  playUrl: string = XPRESS_ANDROID_PLAY_STORE_URL,
): ClientStoreLinkCta {
  if (device === "android") {
    const play = (playUrl ?? "").trim() || XPRESS_ANDROID_PLAY_STORE_URL;
    return { kind: "link", url: play, label: "Get the app" };
  }
  return { kind: "link", url: XPRESS_IOS_APP_STORE_URL, label: "Get the app" };
}

export function storeCtaForUserAgent(
  userAgent: string | null | undefined,
  playUrl: string = XPRESS_ANDROID_PLAY_STORE_URL,
  platformHint?: string | null,
): ClientStoreLinkCta {
  return storeCtaForDevice(detectClientStoreDevice(userAgent, platformHint), playUrl);
}

/** Default store URL for emails/SMS (device unknown): iPhone App Store only. */
export function defaultOutboundStoreUrl(
  envOverride?: string | null,
): string {
  const override = (envOverride ?? "").trim();
  if (override) {
    try {
      const url = new URL(override);
      if (url.protocol === "https:" || url.protocol === "http:") return url.toString();
    } catch {
      /* fall through */
    }
  }
  return XPRESS_IOS_APP_STORE_URL;
}

/** Canonical Play Store URL for a package (documentation / tests). */
export function expectedPlayStoreUrl(packageName = CLIENT_ANDROID_PACKAGE_NAME): string {
  return `https://play.google.com/store/apps/details?id=${packageName}`;
}
