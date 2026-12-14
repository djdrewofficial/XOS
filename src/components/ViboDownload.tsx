/* Device-aware download CTAs for the post-booking planning page.
   URLs come from clientAppStores (Xpress app), not journey_settings Vibo links.
   Device is detected on the server so the first paint matches the visitor. */

import {
  ANDROID_APP_COMING_SOON,
  XPRESS_ANDROID_PLAY_STORE_URL,
  XPRESS_IOS_APP_STORE_URL,
  type ClientStoreDevice,
  storeCtaForDevice,
} from "@/lib/clientAppStores";

export default function ViboDownload({ device }: { device: ClientStoreDevice }) {
  const cta = storeCtaForDevice(device);
  const play = (XPRESS_ANDROID_PLAY_STORE_URL ?? "").trim();

  const secondary: { label: string; url: string }[] = [];
  if (device !== "ios") {
    secondary.push({ label: "Download for iPhone", url: XPRESS_IOS_APP_STORE_URL });
  }
  if (device !== "android" && play) {
    secondary.push({ label: "Download for Android", url: play });
  }

  return (
    <div className="space-y-2">
      {cta.kind === "link" ? (
        <a
          href={cta.url}
          target="_blank"
          rel="noopener noreferrer"
          className="block w-full rounded-xl bg-gradient-to-r from-brand to-brand-light px-4 py-3 text-center text-sm font-semibold text-white shadow-lg shadow-brand/30 transition-all hover:brightness-110"
        >
          {device === "ios" ? "Download for iPhone" : device === "android" ? "Download for Android" : "Get the app"}
        </a>
      ) : (
        <p className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-center text-sm text-zinc-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-zinc-300">
          {ANDROID_APP_COMING_SOON}. You can keep planning on the web for now.
        </p>
      )}
      {secondary.length > 0 && (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          {secondary.map((b) => (
            <a
              key={b.url}
              href={b.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-zinc-500 underline hover:text-brand"
            >
              {b.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
