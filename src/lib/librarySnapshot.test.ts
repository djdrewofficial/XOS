import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyDiffToSnapshot,
  diffSnapshots,
  emptySnapshot,
  parseSnapshot,
  serializeSnapshot,
} from "../../apps/library-scanner/shared/snapshot";

describe("library snapshot diff", () => {
  it("detects upserts and removals", () => {
    const prev = emptySnapshot("vol-a");
    prev.tracks["a.mp3"] = {
      relativePath: "a.mp3",
      contentHash: "aaa",
      sizeBytes: 10,
      mtimeMs: 1,
    };
    prev.tracks["b.mp3"] = {
      relativePath: "b.mp3",
      contentHash: "bbb",
      sizeBytes: 20,
      mtimeMs: 2,
    };

    const diff = diffSnapshots(prev, [
      {
        relativePath: "a.mp3",
        contentHash: "aaa2",
        sizeBytes: 11,
        mtimeMs: 3,
      },
      {
        relativePath: "c.mp3",
        contentHash: "ccc",
        sizeBytes: 30,
        mtimeMs: 4,
      },
    ]);
    assert.equal(diff.upserts.length, 2);
    assert.deepEqual(diff.removals, ["b.mp3"]);

    const next = applyDiffToSnapshot(prev, diff, "vol-a");
    assert.equal(Object.keys(next.tracks).sort().join(","), "a.mp3,c.mp3");
    assert.equal(next.tracks["a.mp3"]!.contentHash, "aaa2");
  });

  it("serializes and parses", () => {
    const snap = emptySnapshot("vol");
    const text = serializeSnapshot(snap);
    assert.equal(parseSnapshot(text).volumeIdentity, "vol");
  });
});
