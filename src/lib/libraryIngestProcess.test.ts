import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateDriveRelativePath } from "../../apps/library-scanner/shared/paths";
import { escapeLike, processIngestBatch } from "./library/ingest";
import { createMemorySupabase } from "./library/testing/memorySupabase";

const auth = {
  tokenId: "70000000-0000-4000-8000-000000000001",
  deviceId: "d0000000-0000-4000-8000-000000000001",
  employeeId: "a0000000-0000-4000-8000-000000000001",
  scopes: ["library.ingest" as const],
};
const VOL = "volume-uuid-0001";

function update(relativePath: string, extra: Record<string, unknown> = {}) {
  return { type: "songUpdate", driveVolumeIdentity: VOL, driveLabel: "SSD", relativePath, title: relativePath, ...extra };
}

describe("ingest processing", () => {
  it("handles a full 1000-action batch with a bounded number of DB round trips", async () => {
    const { client, db } = createMemorySupabase();
    const actions = Array.from({ length: 1000 }, (_, i) =>
      update(`Pop/${i}.mp3`, {
        plays: [{ sourceApp: "serato", playedAt: "2026-05-01T20:00:00Z", durationSec: 120 }],
      }),
    );
    const res = await processIngestBatch(client, auth, { idempotencyKey: "scan-aaaa-0", actions });
    assert.ok(res.ok);
    assert.equal(res.result.accepted, 1000);
    assert.equal(db.tables.dj_library_tracks!.length, 1000);
    assert.equal(db.tables.dj_library_play_history!.length, 1000);
    assert.ok(db.log.length < 20, `expected batched writes, saw ${db.log.length} calls`);
  });

  it("is idempotent per key and rejects a reused key with a different body", async () => {
    const { client, db } = createMemorySupabase();
    const body = { idempotencyKey: "scan-bbbb-0", actions: [update("a.mp3")] };
    const first = await processIngestBatch(client, auth, body);
    const again = await processIngestBatch(client, auth, body);
    assert.ok(first.ok && again.ok);
    assert.equal(again.result.idempotent, true);
    assert.equal(db.tables.dj_library_tracks!.length, 1);
    const reuse = await processIngestBatch(client, auth, { ...body, actions: [update("b.mp3")] });
    assert.ok(!reuse.ok && reuse.status === 409);
  });

  it("treats _ and % in folder names literally when removing a folder", async () => {
    const { client, db } = createMemorySupabase();
    await processIngestBatch(client, auth, {
      idempotencyKey: "scan-cccc-0",
      actions: [update("My_Music/a.mp3"), update("MyXMusic/b.mp3"), update("100%/c.mp3"), update("100x/d.mp3")],
    });
    await processIngestBatch(client, auth, {
      idempotencyKey: "scan-cccc-1",
      actions: [
        { type: "folderRemoval", driveVolumeIdentity: VOL, relativePath: "My_Music" },
        { type: "folderRemoval", driveVolumeIdentity: VOL, relativePath: "100%" },
      ],
    });
    const present = Object.fromEntries(db.tables.dj_library_tracks!.map((t) => [t.relative_path, t.present]));
    assert.deepEqual(present, {
      "My_Music/a.mp3": false,
      "MyXMusic/b.mp3": true,
      "100%/c.mp3": false,
      "100x/d.mp3": true,
    });
    assert.equal(escapeLike("a_b%c\\d"), "a\\_b\\%c\\\\d");
  });

  it("marks removed songs absent, including names with quotes and commas", async () => {
    const { client, db } = createMemorySupabase();
    const names = ["Pop/keep.mp3", 'Pop/Song "Live", Pt. 2.mp3', "Pop/(Intro).mp3"];
    await processIngestBatch(client, auth, { idempotencyKey: "scan-dddd-0", actions: names.map((n) => update(n)) });
    await processIngestBatch(client, auth, {
      idempotencyKey: "scan-dddd-1",
      actions: names.slice(1).map((relativePath) => ({ type: "songRemoval", driveVolumeIdentity: VOL, relativePath })),
    });
    const present = db.tables.dj_library_tracks!.filter((t) => t.present).map((t) => t.relative_path);
    assert.deepEqual(present, ["Pop/keep.mp3"]);
  });

  it("never creates a drive from a removal for an unknown volume", async () => {
    const { client, db } = createMemorySupabase();
    const res = await processIngestBatch(client, auth, {
      idempotencyKey: "scan-eeee-0",
      actions: [{ type: "songRemoval", driveVolumeIdentity: "volume-uuid-unknown", relativePath: "x.mp3" }],
    });
    assert.ok(res.ok);
    assert.equal((db.tables.dj_library_drives ?? []).length, 0);
  });

  it("merges play chunks for the same song in one batch instead of overwriting", async () => {
    const { client, db } = createMemorySupabase();
    const chunk1 = Array.from({ length: 50 }, (_, i) => ({
      sourceApp: "serato" as const,
      playedAt: new Date(Date.UTC(2026, 4, 1, 12, 0, i)).toISOString(),
      durationSec: 120,
    }));
    const chunk2 = Array.from({ length: 25 }, (_, i) => ({
      sourceApp: "serato" as const,
      playedAt: new Date(Date.UTC(2026, 4, 1, 13, 0, i)).toISOString(),
      durationSec: 90,
    }));
    const res = await processIngestBatch(client, auth, {
      idempotencyKey: "scan-chunks-0",
      actions: [
        update("Pop/long-history.mp3", { plays: chunk1 }),
        update("Pop/long-history.mp3", { plays: chunk2 }),
      ],
    });
    assert.ok(res.ok);
    assert.equal(db.tables.dj_library_tracks!.length, 1);
    assert.equal(db.tables.dj_library_play_history!.length, 75);
  });

  it("ignores duplicate plays on resend via (track_id, source_app, played_at)", async () => {
    const { client, db } = createMemorySupabase();
    const play = {
      sourceApp: "serato" as const,
      playedAt: "2026-05-01T20:00:00.000Z",
      durationSec: 120,
    };
    const first = await processIngestBatch(client, auth, {
      idempotencyKey: "scan-dedupe-0",
      actions: [update("Pop/a.mp3", { plays: [play] })],
    });
    assert.ok(first.ok);
    assert.equal(db.tables.dj_library_play_history!.length, 1);
    // Different idempotency key, same play row — upsert ignoreDuplicates must not grow.
    const again = await processIngestBatch(client, auth, {
      idempotencyKey: "scan-dedupe-1",
      actions: [update("Pop/a.mp3", { plays: [play, { ...play, playedAt: "2026-05-01T21:00:00.000Z" }] })],
    });
    assert.ok(again.ok);
    assert.equal(db.tables.dj_library_play_history!.length, 2);
  });

  it("rejects absolute paths and stores no mount point", async () => {
    const { client, db } = createMemorySupabase();
    for (const relativePath of ["/Volumes/SSD/a.mp3", "Users/drew/Music/a.mp3", "Volumes/SSD/a.mp3", "a/../../etc/passwd"]) {
      const res = await processIngestBatch(client, auth, {
        idempotencyKey: `scan-ffff-${relativePath.length}`,
        actions: [update(relativePath)],
      });
      assert.ok(!res.ok && res.status === 400, relativePath);
    }
    assert.equal((db.tables.dj_library_tracks ?? []).length, 0);
  });
});

describe("drive-relative path rules", () => {
  it("accepts real-world file and folder names", () => {
    for (const p of [
      "Music/Michael Bublé/Home/01 Home.mp3",
      "Wait... (Remix).mp3",
      "Crates/Library/House/track.mp3",
      "Music/Users Guide/a.mp3",
      "Music/Volumes 1-3/a.mp3",
    ]) {
      assert.equal(validateDriveRelativePath(p).ok, true, p);
    }
  });

  it("still rejects traversal and stripped absolute prefixes", () => {
    for (const p of ["Backup/Users/drew/Music/a.mp3", "x/Volumes/y/a.mp3", "../a.mp3", "a/../b.mp3", "./a.mp3", "Users/drew/a.mp3", "home/drew/a.mp3", "Volumes/X/a.mp3", "private/var/a.mp3", "~/Music/a.mp3", "/abs.mp3"]) {
      assert.equal(validateDriveRelativePath(p).ok, false, p);
    }
  });
});
