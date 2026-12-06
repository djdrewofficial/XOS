import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CLIENT_ANDROID_PACKAGE_NAME } from "./clientApp.ts";
import { GET } from "../app/.well-known/assetlinks.json/route.ts";

const root = join(import.meta.dirname, "../..");

describe("Android Digital Asset Links", () => {
  it("serves assetlinks.json as application/json with both signing fingerprints", async () => {
    const res = GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "application/json");
    const body = await res.json();
    assert.deepEqual(body, [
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
    ]);
    assert.equal(CLIENT_ANDROID_PACKAGE_NAME, "com.xpressentertainment.client");
  });

  it("excludes /.well-known from the middleware matcher (no auth / origin lock)", () => {
    const mw = readFileSync(join(root, "src/middleware.ts"), "utf8");
    assert.match(mw, /\\.well-known\//);
    assert.match(mw, /pathname\.startsWith\("\/\.well-known\/"\)/);
  });
});
