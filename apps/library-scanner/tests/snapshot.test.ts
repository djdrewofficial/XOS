import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyDiffToSnapshot,
  diffSnapshots,
  emptySnapshot,
  parseSnapshot,
  serializeSnapshot,
  type SnapshotTrack,
} from "../shared/snapshot.ts";

function track(path: string, hash = "abc", size = 10, mtime = 100): SnapshotTrack {
  return { relativePath: path, contentHash: hash, sizeBytes: size, mtimeMs: mtime };
}

describe("snapshot diff", () => {
  it("reports upserts for new and changed tracks", () => {
    const prev = emptySnapshot("vol1");
    prev.tracks["a.mp3"] = track("a.mp3", "h1", 1, 1);
    prev.tracks["b.mp3"] = track("b.mp3", "h2", 2, 2);

    const current = [
      track("a.mp3", "h1", 1, 1), // unchanged
      track("b.mp3", "h2-changed", 2, 2), // hash change
      track("c.mp3", "h3", 3, 3), // new
    ];
    const diff = diffSnapshots(prev, current);
    assert.deepEqual(
      diff.upserts.map((t) => t.relativePath).sort(),
      ["b.mp3", "c.mp3"],
    );
    assert.deepEqual(diff.removals, []);
  });

  it("reports removals when tracks disappear", () => {
    const prev = emptySnapshot("vol1");
    prev.tracks["gone.mp3"] = track("gone.mp3");
    prev.tracks["stay.mp3"] = track("stay.mp3");
    const diff = diffSnapshots(prev, [track("stay.mp3")]);
    assert.deepEqual(diff.removals, ["gone.mp3"]);
    assert.equal(diff.upserts.length, 0);
  });

  it("applyDiffToSnapshot updates watermark and membership", () => {
    const prev = emptySnapshot("vol1");
    prev.tracks["old.mp3"] = track("old.mp3");
    prev.syncedPlayKeys = ["serato:1.session:0"];
    const diff = {
      upserts: [track("new.mp3", "n")],
      removals: ["old.mp3"],
    };
    const next = applyDiffToSnapshot(prev, diff, "vol1", {
      syncedPlayKeys: ["serato:1.session:0", "serato:1.session:1"],
      seratoDbHwmByLocation: { abcdef0123456789abcdef0123456789: 42 },
    });
    assert.equal(next.tracks["old.mp3"], undefined);
    assert.equal(next.tracks["new.mp3"]?.contentHash, "n");
    assert.deepEqual(next.syncedPlayKeys, ["serato:1.session:0", "serato:1.session:1"]);
    assert.equal(next.seratoDbHwmByLocation?.["abcdef0123456789abcdef0123456789"], 42);
    assert.ok(Date.parse(next.updatedAt) > 0);
  });

  it("serialize/parse round trip preserves syncedPlayKeys and SQLite HWM", () => {
    const snap = emptySnapshot("vol-xyz");
    snap.tracks["x.mp3"] = track("x.mp3", "deadbeef", 99, 123);
    snap.syncedPlayKeys = ["serato:2.session:3"];
    snap.seratoDbHwmByLocation = { "00112233445566778899aabbccddeeff": 99 };
    const text = serializeSnapshot(snap);
    const parsed = parseSnapshot(text);
    assert.deepEqual(parsed, snap);
  });

  it("parseSnapshot accepts legacy snapshots without syncedPlayKeys / HWM", () => {
    const legacy = {
      version: 1 as const,
      volumeIdentity: "vol-old",
      updatedAt: "2024-01-01T00:00:00.000Z",
      tracks: { "a.mp3": track("a.mp3") },
    };
    const parsed = parseSnapshot(JSON.stringify(legacy));
    assert.deepEqual(parsed.syncedPlayKeys, []);
    assert.deepEqual(parsed.seratoDbHwmByLocation, {});
    assert.equal(parsed.tracks["a.mp3"]?.relativePath, "a.mp3");
  });
});
