import { CLIENT_ANDROID_PACKAGE_NAME } from "@/lib/clientApp";

/* Android App Links for https://xos.xpressdjs.com
   Google fetches /.well-known/assetlinks.json with no cookies. Fingerprints:
   Play App Signing key, then the EAS upload key. */

export const dynamic = "force-dynamic";

const ASSET_LINKS = [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: CLIENT_ANDROID_PACKAGE_NAME,
      sha256_cert_fingerprints: [
        "F8:6A:4F:75:D6:41:FA:67:62:F8:66:56:CE:DC:72:89:F4:A8:5E:BE:43:07:CC:E9:36:1E:66:F1:65:1E:61:86",
        "43:11:56:68:B0:02:E4:E0:4D:58:0D:90:67:BA:ED:40:91:E0:54:9B:BF:58:27:A6:4F:0F:CC:8D:9F:2B:49:F6",
      ],
    },
  },
];

export function GET() {
  return new Response(JSON.stringify(ASSET_LINKS), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300",
    },
  });
}
