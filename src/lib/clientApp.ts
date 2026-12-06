/** iOS bundle id from xpress-client app.json (expo.ios.bundleIdentifier). */
export const CLIENT_IOS_BUNDLE_ID = "com.xpressentertainment.client";

/** Android applicationId from xpress-client app.json (expo.android.package). */
export const CLIENT_ANDROID_PACKAGE_NAME = "com.xpressentertainment.client";

/** URL scheme from xpress-client app.json (expo.scheme). */
export const CLIENT_APP_SCHEME = "xpressclient";

/**
 * WebView `baseUrl` used by xpress-client SafeEmbedWebView when rendering
 * notification screens. Must be listed in `screen.render.allowed_origins` or
 * build 34 treats the initial load as an external https navigation and opens
 * Safari (typically https://xos.xpressdjs.com).
 */
export const CLIENT_WEBVIEW_BASE_ORIGIN = "https://xos.xpressdjs.com";
