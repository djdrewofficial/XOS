/* Device-aware download CTAs for the post-booking planning page.
   Always shows both store listings; the primary button matches the visitor's device. */

import {
  XPRESS_ANDROID_PLAY_STORE_URL,
  XPRESS_IOS_APP_STORE_URL,
  type ClientStoreDevice,
  storeCtaForDevice,
} from "@/lib/clientAppStores";

export default function StoreDownload({ device }: { device: ClientStoreDevice }) {
  const cta = storeCtaForDevice(device);

  const secondary: { label: string; url: string }[] = [];
  if (device !== "ios") {
    secondary.push({ label: "Download for iPhone", url: XPRESS_IOS_APP_STORE_URL });
  }
  if (device !== "android") {
    secondary.push({ label: "Download for Android", url: XPRESS_ANDROID_PLAY_STORE_URL });
  }

  return (
    <div className="space-y-2">
      <a
        href={cta.url}
        target="_blank"
        rel="noopener noreferrer"
        className="block w-full rounded-xl bg-gradient-to-r from-brand to-brand-light px-4 py-3 text-center text-sm font-semibold text-white shadow-lg shadow-brand/30 transition-all hover:brightness-110"
      >
        {device === "ios" ? "Download for iPhone" : device === "android" ? "Download for Android" : "Get the app"}
      </a>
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
