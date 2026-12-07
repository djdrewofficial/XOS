import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeSeratoCrate } from "../shared/crate.ts";
import { parseM3u8 } from "../shared/m3u8.ts";
import { internalCratePath, planExport } from "../shared/exportPlan.ts";

const HOME = "/Users/drew";
const GIG = { volumeIdentityHash: "hash-gig", driveRoot: "/Volumes/GIG", label: "GIG" };
const BACKUP = { volumeIdentityHash: "hash-backup", driveRoot: "/Volumes/BACKUP", label: "BACKUP" };

const crate = (contents: Buffer | string) => decodeSeratoCrate(contents as Buffer).paths;

describe("export plan — Serato crates", () => {
  it("internal tracks get the home prefix so Serato resolves them from /", () => {
    assert.equal(internalCratePath(HOME, "Music/Pop/a.mp3"), "Users/drew/Music/Pop/a.mp3");
    const { files, skipped } = planExport({
      format: "serato_crate",
      name: "Smith Wedding",
      homeDir: HOME,
      mounted: [],
      selections: [{ relativePath: "Music/Pop/a.mp3", isInternal: true }],
    });
    assert.deepEqual(skipped, []);
    assert.equal(files.length, 1);
    assert.equal(files[0].path, "/Users/drew/Music/_Serato_/Subcrates/Smith Wedding.crate");
    assert.deepEqual(crate(files[0].contents), ["Users/drew/Music/Pop/a.mp3"]);
  });

  it("writes one crate per external drive, on that drive, with volume-relative paths", () => {
    const { files } = planExport({
      format: "serato_crate",
      name: "Gig",
      homeDir: HOME,
      mounted: [GIG, BACKUP],
      selections: [
        { relativePath: "DJ/one.mp3", volumeIdentityHash: "hash-gig" },
        { relativePath: "Old/two.mp3", volumeIdentityHash: "hash-backup" },
        { relativePath: "DJ/three.mp3", volumeIdentityHash: "hash-gig" },
        { relativePath: "Music/local.mp3", isInternal: true },
      ],
    });
    const byPath = new Map(files.map((f) => [f.path, crate(f.contents)]));
    assert.deepEqual(byPath.get("/Volumes/GIG/_Serato_/Subcrates/Gig.crate"), [
      "DJ/one.mp3",
      "DJ/three.mp3",
    ]);
    assert.deepEqual(byPath.get("/Volumes/BACKUP/_Serato_/Subcrates/Gig.crate"), ["Old/two.mp3"]);
    assert.deepEqual(byPath.get("/Users/drew/Music/_Serato_/Subcrates/Gig.crate"), [
      "Users/drew/Music/local.mp3",
    ]);
    assert.equal(files.length, 3);
  });

  it("never writes external tracks into the internal crate when their drive is unplugged", () => {
    const { files, skipped } = planExport({
      format: "serato_crate",
      name: "Gig",
      homeDir: HOME,
      mounted: [GIG],
      selections: [
        { relativePath: "Music/local.mp3", isInternal: true },
        { relativePath: "Old/two.mp3", volumeIdentityHash: "hash-backup" },
      ],
    });
    assert.deepEqual(files.map((f) => f.path), ["/Users/drew/Music/_Serato_/Subcrates/Gig.crate"]);
    assert.deepEqual(crate(files[0].contents), ["Users/drew/Music/local.mp3"]);
    assert.deepEqual(skipped, [{ relativePath: "Old/two.mp3", reason: "drive_not_connected" }]);
  });

  it("returns no files (not a misplaced crate) when every drive is unplugged", () => {
    const { files, skipped } = planExport({
      format: "serato_crate",
      name: "Gig",
      homeDir: HOME,
      mounted: [],
      selections: [{ relativePath: "DJ/one.mp3", volumeIdentityHash: "hash-gig" }],
    });
    assert.deepEqual(files, []);
    assert.equal(skipped.length, 1);
  });

  it("rejects an empty export", () => {
    assert.throws(
      () => planExport({ format: "serato_crate", name: "x", homeDir: HOME, mounted: [], selections: [] }),
      /export_empty/,
    );
  });
});

describe("export plan — m3u8", () => {
  it("uses absolute local paths across drives, in export order", () => {
    const { files } = planExport({
      format: "m3u8",
      name: "Gig",
      homeDir: HOME,
      mounted: [GIG],
      selections: [
        { relativePath: "DJ/one.mp3", volumeIdentityHash: "hash-gig", artist: "A", title: "One", durationMs: 200_400 },
        { relativePath: "Music/local.mp3", isInternal: true },
        { relativePath: "Gone/x.mp3", volumeIdentityHash: "hash-backup" },
      ],
    });
    assert.equal(files.length, 1);
    assert.equal(files[0].path, "/Users/drew/Music/Gig.m3u8");
    const entries = parseM3u8(String(files[0].contents));
    assert.deepEqual(
      entries.map((e) => e.path),
      ["/Volumes/GIG/DJ/one.mp3", "/Users/drew/Music/local.mp3"],
    );
    assert.equal(entries[0].title, "A - One");
    assert.equal(entries[0].durationSec, 200);
  });
});
