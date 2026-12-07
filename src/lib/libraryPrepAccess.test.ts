import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildExportSelections,
  loadPrepRunForCaller,
  PrepAccessError,
  regeneratePrepMatches,
  resolvePrepView,
  setPrepDecision,
} from "./library/prep";
import { createMemorySupabase } from "./library/testing/memorySupabase";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const EVENT = "e0000000-0000-4000-8000-000000000001";
const OTHER_EVENT = "e0000000-0000-4000-8000-000000000002";
const EMP_A = "a0000000-0000-4000-8000-000000000001";
const EMP_B = "b0000000-0000-4000-8000-000000000001";
const DEV_A = "da000000-0000-4000-8000-000000000001";
const DEV_B = "db000000-0000-4000-8000-000000000001";
const DRIVE_A = "fa000000-0000-4000-8000-000000000001";
const DRIVE_B = "fb000000-0000-4000-8000-000000000001";
const RUN_A = "1a000000-0000-4000-8000-000000000001";
const RUN_B = "1b000000-0000-4000-8000-000000000001";
const SEC_1 = "5e000000-0000-4000-8000-000000000001";
const SEC_2 = "5e000000-0000-4000-8000-000000000002";
const SEC_DELETED = "5e000000-0000-4000-8000-000000000003";

const djA = { employeeId: EMP_A, isAdmin: false };
const djB = { employeeId: EMP_B, isAdmin: false };
const admin = { employeeId: "ad000000-0000-4000-8000-000000000001", isAdmin: true };

function seed() {
  return createMemorySupabase({
    dj_library_devices: [
      { id: DEV_A, employee_id: EMP_A, label: "Mac A" },
      { id: DEV_B, employee_id: EMP_B, label: "Mac B" },
    ],
    dj_library_drives: [
      { id: DRIVE_A, device_id: DEV_A, volume_identity_hash: "a".repeat(64), is_internal: false },
      { id: DRIVE_B, device_id: DEV_B, volume_identity_hash: "b".repeat(64), is_internal: true },
    ],
    dj_library_tracks: [
      { id: "7a000000-0000-4000-8000-000000000001", drive_id: DRIVE_A, relative_path: "Pop/Wanted.mp3", title: "Wanted", artist: "Hunter Hayes", present: true, removed_at: null, duration_ms: 200000 },
      { id: "7a000000-0000-4000-8000-000000000002", drive_id: DRIVE_A, relative_path: "Pop/Gone.mp3", title: "Gone", artist: "X", present: false, removed_at: "2026-01-01T00:00:00Z" },
      { id: "7a000000-0000-4000-8000-000000000003", drive_id: DRIVE_A, relative_path: "Rock/Bad.mp3", title: "Bad Song", artist: "Y", present: true, removed_at: null },
      { id: "7a000000-0000-4000-8000-000000000004", drive_id: DRIVE_A, relative_path: "Pop/First.mp3", title: "First Dance", artist: "Z", present: true, removed_at: null },
      { id: "7b000000-0000-4000-8000-000000000001", drive_id: DRIVE_B, relative_path: "Secret/B-only.mp3", title: "Wanted", artist: "Hunter Hayes", present: true, removed_at: null },
    ],
    planning_sections: [
      { id: SEC_1, event_id: EVENT, title: "Dinner", sort_order: 2, deleted_by_host_at: null },
      { id: SEC_2, event_id: EVENT, title: "First Dance", sort_order: 1, deleted_by_host_at: null },
      { id: SEC_DELETED, event_id: EVENT, title: "Old", sort_order: 0, deleted_by_host_at: "2026-01-01T00:00:00Z" },
    ],
    planning_songs: [
      { id: "50000000-0000-4000-8000-000000000001", event_id: EVENT, section_id: SEC_1, title: "Wanted", artist: "Hunter Hayes", must_play: false, do_not_play: false, hidden_at: null, sort_order: 0 },
      { id: "50000000-0000-4000-8000-000000000002", event_id: EVENT, section_id: SEC_1, title: "Bad Song", artist: "Y", must_play: false, do_not_play: true, hidden_at: null, sort_order: 1 },
      { id: "50000000-0000-4000-8000-000000000003", event_id: EVENT, section_id: SEC_2, title: "First Dance", artist: "Z", must_play: true, do_not_play: false, hidden_at: null, sort_order: 0 },
      { id: "50000000-0000-4000-8000-000000000004", event_id: EVENT, section_id: SEC_1, title: "Moderated", artist: "Q", must_play: false, do_not_play: false, hidden_at: "2026-01-01T00:00:00Z", sort_order: 2 },
      { id: "50000000-0000-4000-8000-000000000005", event_id: EVENT, section_id: SEC_DELETED, title: "Wanted", artist: "Hunter Hayes", must_play: false, do_not_play: false, hidden_at: null, sort_order: 0 },
      { id: "50000000-0000-4000-8000-000000000009", event_id: OTHER_EVENT, section_id: SEC_1, title: "Other", artist: "O", must_play: false, do_not_play: false, hidden_at: null, sort_order: 0 },
    ],
    dj_prep_runs: [
      { id: RUN_A, event_id: EVENT, employee_id: EMP_A, device_id: DEV_A, created_at: "2026-01-01" },
      { id: RUN_B, event_id: EVENT, employee_id: EMP_B, device_id: DEV_B, created_at: "2026-01-01" },
    ],
  });
}

const runA = { id: RUN_A, event_id: EVENT, employee_id: EMP_A, device_id: DEV_A };

describe("prep run ownership", () => {
  it("lets the owning DJ and admins load a run, but not another DJ", async () => {
    const { client } = seed();
    assert.equal((await loadPrepRunForCaller(client, djA, EVENT, RUN_A)).id, RUN_A);
    assert.equal((await loadPrepRunForCaller(client, admin, EVENT, RUN_A)).id, RUN_A);
    await assert.rejects(loadPrepRunForCaller(client, djB, EVENT, RUN_A), PrepAccessError);
  });

  it("rejects a run id paired with a different event (assigned-elsewhere DJ)", async () => {
    const { client } = seed();
    await assert.rejects(loadPrepRunForCaller(client, djA, OTHER_EVENT, RUN_A), PrepAccessError);
    await assert.rejects(loadPrepRunForCaller(client, admin, OTHER_EVENT, RUN_A), PrepAccessError);
  });

  it("ignores ?device= and ?run= values that point at another DJ's data", async () => {
    const { client } = seed();
    const view = await resolvePrepView(client, {
      eventId: EVENT,
      caller: djA,
      devices: [{ id: DEV_A }],
      deviceParam: DEV_B,
      runParam: RUN_B,
    });
    assert.equal(view.deviceId, DEV_A);
    assert.equal(view.prepRunId, null);
    const own = await resolvePrepView(client, { eventId: EVENT, caller: djA, devices: [{ id: DEV_A }] });
    assert.equal(own.prepRunId, RUN_A);
    const otherEvent = await resolvePrepView(client, {
      eventId: OTHER_EVENT,
      caller: djA,
      devices: [{ id: DEV_A }],
      runParam: RUN_A,
    });
    assert.equal(otherEvent.prepRunId, null);
  });
});

describe("prep decisions", () => {
  it("refuses to pick another DJ's track (no cross-library injection)", async () => {
    const { client, db } = seed();
    await assert.rejects(
      setPrepDecision(client, {
        run: runA,
        planningSongId: "50000000-0000-4000-8000-000000000001",
        decision: "pick",
        trackId: "7b000000-0000-4000-8000-000000000001",
      }),
      /not found on this computer/,
    );
    assert.equal((db.tables.dj_prep_selections ?? []).length, 0);
  });

  it("refuses songs from another event, removed files, and do-not-play picks", async () => {
    const { client } = seed();
    await assert.rejects(
      setPrepDecision(client, { run: runA, planningSongId: "50000000-0000-4000-8000-000000000009", decision: "skip" }),
      /not found on this event/,
    );
    await assert.rejects(
      setPrepDecision(client, {
        run: runA,
        planningSongId: "50000000-0000-4000-8000-000000000001",
        decision: "pick",
        trackId: "7a000000-0000-4000-8000-000000000002",
      }),
      /not found on this computer/,
    );
    await assert.rejects(
      setPrepDecision(client, {
        run: runA,
        planningSongId: "50000000-0000-4000-8000-000000000002",
        decision: "pick",
        trackId: "7a000000-0000-4000-8000-000000000003",
      }),
      /do-not-play/,
    );
  });

  it("stores a valid pick", async () => {
    const { client, db } = seed();
    await setPrepDecision(client, {
      run: runA,
      planningSongId: "50000000-0000-4000-8000-000000000001",
      decision: "pick",
      trackId: "7a000000-0000-4000-8000-000000000001",
    });
    assert.equal(db.tables.dj_prep_selections?.[0]?.track_id, "7a000000-0000-4000-8000-000000000001");
  });
});

describe("prep export selections", () => {
  it("orders must-plays first, then planner order, and drops do-not-play / moderated / foreign / removed picks", async () => {
    const { client, db } = seed();
    // Stale or injected rows written before the guards existed.
    db.tables.dj_prep_selections = [
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000001", track_id: "7a000000-0000-4000-8000-000000000001", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000002", track_id: "7a000000-0000-4000-8000-000000000003", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000003", track_id: "7a000000-0000-4000-8000-000000000004", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000004", track_id: "7a000000-0000-4000-8000-000000000001", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000005", track_id: "7a000000-0000-4000-8000-000000000001", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000001", track_id: "7b000000-0000-4000-8000-000000000001", decision: "pick", sort_order: 0 },
      { prep_run_id: RUN_A, planning_song_id: "50000000-0000-4000-8000-000000000001", track_id: "7a000000-0000-4000-8000-000000000002", decision: "pick", sort_order: 0 },
    ];
    const out = await buildExportSelections(client, runA);
    assert.deepEqual(
      out.map((s) => s.relativePath),
      ["Pop/First.mp3", "Pop/Wanted.mp3"],
    );
    assert.equal(out[0]!.mustPlay, true);
    assert.ok(out.every((s) => s.volumeIdentityHash === "a".repeat(64)));
  });
});

describe("prep matching", () => {
  it("never auto-picks do-not-play songs and skips moderated / deleted-section songs", async () => {
    const { client, db } = seed();
    await regeneratePrepMatches(client, RUN_A);
    const matchedSongs = new Set((db.tables.dj_prep_matches ?? []).map((m) => m.planning_song_id));
    assert.ok(matchedSongs.has("50000000-0000-4000-8000-000000000001"));
    assert.ok(!matchedSongs.has("50000000-0000-4000-8000-000000000002"));
    assert.ok(!matchedSongs.has("50000000-0000-4000-8000-000000000004"));
    assert.ok(!matchedSongs.has("50000000-0000-4000-8000-000000000005"));
    const trackIds = new Set((db.tables.dj_prep_matches ?? []).map((m) => m.track_id));
    assert.ok(!trackIds.has("7b000000-0000-4000-8000-000000000001"), "matched a file from DJ B's computer");
    const dnp = (db.tables.dj_prep_selections ?? []).find(
      (s) => s.planning_song_id === "50000000-0000-4000-8000-000000000002",
    );
    assert.equal(dnp, undefined);
  });

  it("matches against libraries larger than one PostgREST page", async () => {
    const tracks = Array.from({ length: 2500 }, (_, i) => ({
      id: `7c000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      drive_id: DRIVE_A,
      relative_path: `Bulk/${i}.mp3`,
      title: `Filler ${i}`,
      artist: "Nobody",
      present: true,
      removed_at: null,
    }));
    tracks.push({
      id: "7c000000-0000-4000-8000-999999999999",
      drive_id: DRIVE_A,
      relative_path: "Zzz/Wanted.mp3",
      title: "Wanted",
      artist: "Hunter Hayes",
      present: true,
      removed_at: null,
    });
    const { client, db } = createMemorySupabase({
      dj_library_drives: [{ id: DRIVE_A, device_id: DEV_A, volume_identity_hash: "a".repeat(64), is_internal: false }],
      dj_library_tracks: tracks,
      planning_sections: [{ id: SEC_1, event_id: EVENT, title: "Dinner", sort_order: 0, deleted_by_host_at: null }],
      planning_songs: [
        { id: "50000000-0000-4000-8000-000000000001", event_id: EVENT, section_id: SEC_1, title: "Wanted", artist: "Hunter Hayes", must_play: false, do_not_play: false, hidden_at: null, sort_order: 0 },
      ],
      dj_prep_runs: [{ id: RUN_A, event_id: EVENT, employee_id: EMP_A, device_id: DEV_A }],
    });
    await regeneratePrepMatches(client, RUN_A);
    const top = (db.tables.dj_prep_matches ?? []).find((m) => m.rank === 1);
    assert.equal(top?.track_id, "7c000000-0000-4000-8000-999999999999");
  });
});

describe("prep wiring", () => {
  it("routes every run-id server action through the ownership guard", () => {
    const src = read("src/app/(app)/prep/[eventId]/actions.ts");
    for (const fn of ["rematchPrep", "decidePrepSong", "prepareExportPayload"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}`));
      const next = body.indexOf("export async function", 10);
      assert.match(body.slice(0, next === -1 ? undefined : next), /loadPrepRunForCaller\(/, fn);
    }
  });

  it("reads planning_sections.title (the column that exists) on the prep page", () => {
    const page = read("src/app/(app)/prep/[eventId]/page.tsx");
    assert.doesNotMatch(page, /select\("id, name, sort_order"\)/);
    assert.match(page, /sec\.title/);
  });
});
