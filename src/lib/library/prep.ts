import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { matchAll, type MatchCandidateTrack, type MatchRequest } from "./shared";

export type PrepSectionView = {
  sectionId: string;
  name: string;
  sortOrder: number;
  songs: PrepSongView[];
  missingCount: number;
};

export type PrepSongView = {
  planningSongId: string;
  title: string;
  artist: string | null;
  mustPlay: boolean;
  doNotPlay: boolean;
  durationMs: number | null;
  decision: "pick" | "skip" | "missing" | null;
  selectedTrackId: string | null;
  candidates: {
    trackId: string;
    score: number;
    rank: number;
    relativePath: string;
    bpm: number | null;
    durationMs: number | null;
    versionLabel: string | null;
    reasons: unknown;
  }[];
};

/** Who is acting. Admins (master_admin / admin) may touch any DJ's prep. */
export type PrepCaller = { employeeId: string; isAdmin: boolean };

export type PrepRunRef = {
  id: string;
  event_id: string;
  employee_id: string;
  device_id: string;
};

export class PrepAccessError extends Error {}

/** PostgREST caps every response at max-rows (1000 on Supabase). */
const PAGE_SIZE = 1000;
/** Keep `in.(…)` filters well under proxy URL limits. */
const IN_CHUNK = 150;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Load a prep run only if it belongs to `eventId` and the caller owns it (or is admin). */
export async function loadPrepRunForCaller(
  admin: SupabaseClient,
  caller: PrepCaller,
  eventId: string,
  prepRunId: string,
): Promise<PrepRunRef> {
  const { data: run } = await admin
    .from("dj_prep_runs")
    .select("id, event_id, employee_id, device_id")
    .eq("id", prepRunId)
    .maybeSingle();
  if (!run || run.event_id !== eventId) throw new PrepAccessError("Prep run not found.");
  if (!caller.isAdmin && run.employee_id !== caller.employeeId) {
    throw new PrepAccessError("Prep run not found.");
  }
  return run as PrepRunRef;
}

/** Resolve which device / run the prep page shows. `devices` must already be
    limited to what the caller may see; URL params outside it are ignored. */
export async function resolvePrepView(
  admin: SupabaseClient,
  opts: {
    eventId: string;
    caller: PrepCaller;
    devices: { id: string }[];
    deviceParam?: string | null;
    runParam?: string | null;
  },
): Promise<{ deviceId: string | null; prepRunId: string | null }> {
  const deviceId =
    opts.devices.find((d) => d.id === opts.deviceParam)?.id ?? opts.devices[0]?.id ?? null;
  if (!deviceId) return { deviceId: null, prepRunId: null };
  let q = admin
    .from("dj_prep_runs")
    .select("id, event_id, employee_id, device_id")
    .eq("event_id", opts.eventId)
    .eq("device_id", deviceId);
  if (opts.runParam) q = q.eq("id", opts.runParam);
  if (!opts.caller.isAdmin) q = q.eq("employee_id", opts.caller.employeeId);
  const { data: runs } = await q.order("created_at").limit(1);
  const run = (runs as PrepRunRef[] | null)?.[0];
  return { deviceId, prepRunId: run?.id ?? null };
}

export async function ensurePrepRun(
  admin: SupabaseClient,
  opts: { eventId: string; employeeId: string; deviceId: string },
): Promise<string> {
  const { data: existing } = await admin
    .from("dj_prep_runs")
    .select("id")
    .eq("event_id", opts.eventId)
    .eq("employee_id", opts.employeeId)
    .eq("device_id", opts.deviceId)
    .maybeSingle();
  if (existing?.id) return existing.id as string;

  const { data, error } = await admin
    .from("dj_prep_runs")
    .insert({
      event_id: opts.eventId,
      employee_id: opts.employeeId,
      device_id: opts.deviceId,
      status: "open",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "prep_run_create_failed");
  return data.id as string;
}

type PlanningSongRow = {
  id: string;
  title: string;
  artist: string | null;
  isrc: string | null;
  duration_ms: number | null;
  must_play: boolean | null;
  do_not_play: boolean | null;
  hidden_at: string | null;
  section_id: string;
  sort_order: number | null;
};

/** Songs a DJ should prep: not moderated away and not in a host-deleted section. */
export async function loadPrepSongs(
  admin: SupabaseClient,
  eventId: string,
): Promise<{ songs: PlanningSongRow[]; sectionOrder: Map<string, number> }> {
  const [{ data: sections }, { data: songs }] = await Promise.all([
    admin
      .from("planning_sections")
      .select("id, sort_order, deleted_by_host_at")
      .eq("event_id", eventId),
    admin
      .from("planning_songs")
      .select("id, title, artist, isrc, duration_ms, must_play, do_not_play, hidden_at, section_id, sort_order")
      .eq("event_id", eventId)
      .order("sort_order"),
  ]);
  const sectionOrder = new Map<string, number>();
  const deleted = new Set<string>();
  for (const s of sections ?? []) {
    sectionOrder.set(s.id as string, (s.sort_order as number | null) ?? 0);
    if (s.deleted_by_host_at) deleted.add(s.id as string);
  }
  const live = ((songs ?? []) as PlanningSongRow[]).filter(
    (s) => !s.hidden_at && !deleted.has(s.section_id),
  );
  return { songs: live, sectionOrder };
}

async function loadDeviceTracks(
  admin: SupabaseClient,
  deviceId: string,
): Promise<MatchCandidateTrack[]> {
  const { data: drives } = await admin.from("dj_library_drives").select("id").eq("device_id", deviceId);
  const driveIds = (drives ?? []).map((d) => d.id as string);
  const tracks: MatchCandidateTrack[] = [];
  for (const driveId of driveIds) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: page, error } = await admin
        .from("dj_library_tracks")
        .select("id, title, artist, isrc, duration_ms, bpm, relative_path, version_tags, play_count_serato")
        .eq("drive_id", driveId)
        .eq("present", true)
        .is("removed_at", null)
        .order("id")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(error.message);
      for (const t of page ?? []) {
        tracks.push({
          id: t.id as string,
          title: t.title as string | null,
          artist: t.artist as string | null,
          isrc: t.isrc as string | null,
          durationMs: t.duration_ms as number | null,
          bpm: t.bpm != null ? Number(t.bpm) : null,
          relativePath: t.relative_path as string,
          versionTags: (t.version_tags as string[]) ?? [],
          playCountSerato: (t.play_count_serato as number) ?? 0,
        });
      }
      if (!page || page.length < PAGE_SIZE) break;
    }
  }
  return tracks;
}

export async function regeneratePrepMatches(
  admin: SupabaseClient,
  prepRunId: string,
): Promise<{ matchedSongs: number; candidates: number }> {
  const { data: run } = await admin
    .from("dj_prep_runs")
    .select("id, event_id, device_id")
    .eq("id", prepRunId)
    .maybeSingle();
  if (!run) throw new Error("prep_run_not_found");

  const [{ songs }, tracks] = await Promise.all([
    loadPrepSongs(admin, run.event_id as string),
    loadDeviceTracks(admin, run.device_id as string),
  ]);

  const requests: MatchRequest[] = songs.map((s) => ({
    id: s.id,
    title: s.title,
    artist: s.artist ?? "",
    isrc: s.isrc ?? null,
    durationMs: s.duration_ms ?? null,
    mustPlay: Boolean(s.must_play),
    doNotPlay: Boolean(s.do_not_play),
  }));

  const matched = matchAll(requests, tracks, { topN: 5 });

  await admin.from("dj_prep_matches").delete().eq("prep_run_id", prepRunId);

  const rows: Record<string, unknown>[] = [];
  for (const [songId, list] of matched) {
    list.forEach((m, idx) => {
      rows.push({
        prep_run_id: prepRunId,
        planning_song_id: songId,
        track_id: m.trackId,
        score: m.score,
        rank: idx + 1,
        reasons: m.reasons,
        version_label: m.versionLabel,
      });
    });
  }
  for (const part of chunks(rows, 500)) {
    const { error } = await admin.from("dj_prep_matches").insert(part);
    if (error) throw new Error(error.message);
  }

  // Auto-seed picks for high-confidence matches when no selection exists yet
  const { data: existingSel } = await admin
    .from("dj_prep_selections")
    .select("planning_song_id")
    .eq("prep_run_id", prepRunId);
  const selected = new Set((existingSel ?? []).map((s) => s.planning_song_id as string));

  const autoRows: Record<string, unknown>[] = [];
  for (const req of requests) {
    if (selected.has(req.id) || req.doNotPlay) continue;
    const top = matched.get(req.id)?.[0];
    if (top && top.score >= 88) {
      autoRows.push({
        prep_run_id: prepRunId,
        planning_song_id: req.id,
        track_id: top.trackId,
        decision: "pick",
        sort_order: 0,
      });
    } else if (!top) {
      autoRows.push({
        prep_run_id: prepRunId,
        planning_song_id: req.id,
        track_id: null,
        decision: "missing",
        sort_order: 0,
      });
    }
  }
  for (const part of chunks(autoRows, 500)) {
    await admin.from("dj_prep_selections").upsert(part, {
      onConflict: "prep_run_id,planning_song_id",
    });
  }

  await admin
    .from("dj_prep_runs")
    .update({ matched_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", prepRunId);

  return { matchedSongs: matched.size, candidates: rows.length };
}

/** Record a pick / skip / missing decision. The song must belong to the run's
    event, and a picked track must be a present file on the run's own computer. */
export async function setPrepDecision(
  admin: SupabaseClient,
  opts: {
    run: PrepRunRef;
    planningSongId: string;
    decision: "pick" | "skip" | "missing";
    trackId?: string | null;
  },
): Promise<void> {
  if (!["pick", "skip", "missing"].includes(opts.decision)) {
    throw new PrepAccessError("invalid_decision");
  }
  const { data: song } = await admin
    .from("planning_songs")
    .select("id, event_id, do_not_play, hidden_at")
    .eq("id", opts.planningSongId)
    .eq("event_id", opts.run.event_id)
    .maybeSingle();
  if (!song) throw new PrepAccessError("Song not found on this event.");

  if (opts.decision === "pick") {
    if (!opts.trackId) throw new PrepAccessError("pick_requires_track");
    if (song.do_not_play || song.hidden_at) {
      throw new PrepAccessError("This song is on the do-not-play list.");
    }
    const { data: track } = await admin
      .from("dj_library_tracks")
      .select("id, drive_id, present, removed_at")
      .eq("id", opts.trackId)
      .maybeSingle();
    const { data: drive } = track
      ? await admin
          .from("dj_library_drives")
          .select("id, device_id")
          .eq("id", track.drive_id as string)
          .maybeSingle()
      : { data: null };
    if (!track || !drive || drive.device_id !== opts.run.device_id || !track.present || track.removed_at) {
      throw new PrepAccessError("Track not found on this computer.");
    }
  }

  const { error } = await admin.from("dj_prep_selections").upsert(
    {
      prep_run_id: opts.run.id,
      planning_song_id: opts.planningSongId,
      decision: opts.decision,
      track_id: opts.decision === "pick" ? opts.trackId : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "prep_run_id,planning_song_id" },
  );
  if (error) throw new Error(error.message);
}

export type ExportSelection = {
  planningSongId: string;
  title: string;
  artist: string | null;
  relativePath: string;
  driveId: string;
  volumeIdentityHash: string;
  isInternal: boolean;
  durationMs: number | null;
  mustPlay: boolean;
};

/** Ordered picks for a crate / m3u8: must-plays first, then planner order.
    Never includes do-not-play or moderated songs, files that are gone, or
    files from any computer other than the run's own. */
export async function buildExportSelections(
  admin: SupabaseClient,
  run: Pick<PrepRunRef, "id" | "event_id" | "device_id">,
): Promise<ExportSelection[]> {
  const { data: sels } = await admin
    .from("dj_prep_selections")
    .select("planning_song_id, track_id, decision, sort_order")
    .eq("prep_run_id", run.id)
    .eq("decision", "pick");
  if (!sels?.length) return [];

  const trackIds = [...new Set(sels.map((s) => s.track_id as string).filter(Boolean))];

  const [{ songs, sectionOrder }, { data: deviceDrives }] = await Promise.all([
    loadPrepSongs(admin, run.event_id),
    admin
      .from("dj_library_drives")
      .select("id, volume_identity_hash, is_internal")
      .eq("device_id", run.device_id),
  ]);
  const driveMap = new Map(
    (deviceDrives ?? []).map((d) => [
      d.id as string,
      d as { id: string; volume_identity_hash: string; is_internal: boolean },
    ]),
  );

  const trackRows: Record<string, unknown>[] = [];
  for (const part of chunks(trackIds, IN_CHUNK)) {
    const { data } = await admin
      .from("dj_library_tracks")
      .select("id, relative_path, duration_ms, drive_id, present, removed_at")
      .in("id", part);
    trackRows.push(...(data ?? []));
  }
  const trackMap = new Map(trackRows.map((t) => [t.id as string, t]));
  const songMap = new Map(songs.map((s) => [s.id, s]));

  const out: (ExportSelection & { sectionSort: number; songSort: number })[] = [];
  for (const sel of sels) {
    const song = songMap.get(sel.planning_song_id as string);
    const track = trackMap.get(sel.track_id as string);
    if (!song || !track || song.do_not_play) continue;
    if (!track.present || track.removed_at) continue;
    const drive = driveMap.get(track.drive_id as string);
    if (!drive) continue;
    out.push({
      planningSongId: song.id,
      title: song.title,
      artist: song.artist ?? null,
      relativePath: track.relative_path as string,
      driveId: drive.id,
      volumeIdentityHash: drive.volume_identity_hash,
      isInternal: drive.is_internal,
      durationMs: (track.duration_ms as number | null) ?? null,
      mustPlay: Boolean(song.must_play),
      sectionSort: sectionOrder.get(song.section_id) ?? 0,
      songSort: song.sort_order ?? 0,
    });
  }
  out.sort((a, b) => {
    if (a.mustPlay !== b.mustPlay) return a.mustPlay ? -1 : 1;
    if (a.sectionSort !== b.sectionSort) return a.sectionSort - b.sectionSort;
    return a.songSort - b.songSort;
  });
  return out.map(({ sectionSort: _s, songSort: _o, ...rest }) => rest);
}

export async function recordExport(
  admin: SupabaseClient,
  opts: {
    prepRunId: string;
    format: "serato_crate" | "m3u8";
    name: string;
    selections: ExportSelection[];
    deviceId: string;
    tokenId?: string | null;
  },
): Promise<string> {
  const { data, error } = await admin
    .from("dj_prep_exports")
    .insert({
      prep_run_id: opts.prepRunId,
      format: opts.format,
      name: opts.name,
      track_snapshot: opts.selections,
      device_id: opts.deviceId,
      token_id: opts.tokenId ?? null,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "export_record_failed");
  await admin
    .from("dj_prep_runs")
    .update({ status: "exported", updated_at: new Date().toISOString() })
    .eq("id", opts.prepRunId);
  return data.id as string;
}
