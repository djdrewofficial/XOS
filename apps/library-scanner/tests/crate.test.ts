import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SERATO_CRATE_VERSION,
  decodeSeratoCrate,
  encodeSeratoCrate,
  seratoSubcratesDir,
} from "../shared/crate.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("serato crate", () => {
  it("round-trips paths byte-for-byte via encode/decode", () => {
    const paths = [
      "Music/DJ/Track One.mp3",
      "Music/DJ/Folder/Track Two.flac",
      "Library Exports/clean edit.wav",
    ];
    const buf = encodeSeratoCrate(paths);
    const decoded = decodeSeratoCrate(buf);
    assert.equal(decoded.version, SERATO_CRATE_VERSION);
    assert.deepEqual(decoded.paths, paths);

    // Re-encode must match original bytes
    const again = encodeSeratoCrate(decoded.paths);
    assert.equal(Buffer.compare(buf, again), 0);
  });

  it("matches the checked-in fixture bytes", () => {
    const fixture = readFileSync(join(here, "fixtures", "sample.crate"));
    const decoded = decodeSeratoCrate(fixture);
    assert.equal(decoded.version, SERATO_CRATE_VERSION);
    assert.deepEqual(decoded.paths, ["Music/Demo/Alpha.mp3", "Music/Demo/Beta.flac"]);
    const reencoded = encodeSeratoCrate(decoded.paths);
    assert.equal(Buffer.compare(fixture, reencoded), 0);
  });

  it("resolves Subcrates dirs for internal vs external", () => {
    assert.equal(
      seratoSubcratesDir({ isInternal: true, driveRoot: "/", homeDir: "/Users/drew" }),
      "/Users/drew/Music/_Serato_/Subcrates",
    );
    assert.equal(
      seratoSubcratesDir({ isInternal: false, driveRoot: "/Volumes/SSD" }),
      "/Volumes/SSD/_Serato_/Subcrates",
    );
  });
});
