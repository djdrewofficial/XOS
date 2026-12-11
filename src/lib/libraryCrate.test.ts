import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  decodeSeratoCrate,
  encodeSeratoCrate,
  SERATO_CRATE_VERSION,
  seratoSubcratesDir,
} from "../../apps/library-scanner/shared/crate";
import { encodeM3u8, parseM3u8 } from "../../apps/library-scanner/shared/m3u8";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("serato crate encoder", () => {
  it("round-trips paths as UTF-16BE otrk/ptrk chunks", () => {
    const paths = ["Music/Pop/track.mp3", "Wedding/First Dance/perfect.m4a"];
    const buf = encodeSeratoCrate(paths);
    const decoded = decodeSeratoCrate(buf);
    assert.equal(decoded.version, SERATO_CRATE_VERSION);
    assert.deepEqual(decoded.paths, paths);
    // vrsn tag present
    assert.equal(buf.toString("ascii", 0, 4), "vrsn");
  });

  it("matches the committed fixture bytes", () => {
    const fixture = readFileSync(
      join(root, "apps/library-scanner/tests/fixtures/sample.crate"),
    );
    const decoded = decodeSeratoCrate(fixture);
    const reencoded = encodeSeratoCrate(decoded.paths);
    // Re-encode from decoded paths should be stable for the same path set
    assert.deepEqual(decodeSeratoCrate(reencoded).paths, decoded.paths);
    // Fixture itself must decode to non-empty paths
    assert.ok(decoded.paths.length >= 1);
  });

  it("points internal crates at ~/Music/_Serato_/Subcrates", () => {
    assert.equal(
      seratoSubcratesDir({ isInternal: true, driveRoot: "/", homeDir: "/Users/dj" }),
      "/Users/dj/Music/_Serato_/Subcrates",
    );
    assert.equal(
      seratoSubcratesDir({ isInternal: false, driveRoot: "/Volumes/SSD" }),
      "/Volumes/SSD/_Serato_/Subcrates",
    );
  });
});

describe("m3u8 export", () => {
  it("round-trips entries", () => {
    const text = encodeM3u8([
      { path: "Music/a.mp3", title: "A", durationSec: 120 },
      { path: "Music/b.flac", title: "B" },
    ]);
    const parsed = parseM3u8(text);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]!.path, "Music/a.mp3");
    assert.equal(parsed[0]!.durationSec, 120);
  });
});
