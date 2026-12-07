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

  const [{ data: songs }, { data: drives }] = await Promise.all([
    admin
      .from("planning_songs")
      .select("id, title, artist, isrc, duration_ms, must_play, do_not_play, section_id, sort_order")
      .eq("event_id", run.event_id)
      .order("sort_order"),
    admin.from("dj_library_drives").select("id").eq("device_id", run.device_id),
  ]);

  const driveIds = (drives ?? []).map((d) => d.id as string);
  let tracks: MatchCandidateTrack[] = [];
  if (driveIds.length) {
    const { data: trackRows } = await admin
      .from("dj_library_tracks")
      .select(
        "id, title, artist, isrc, duration_ms, bpm, relative_path, version_tags, play_count_serato",
      )
      .in("drive_id", driveIds)
      .eq("present", true)
      .is("removed_at", null);
    tracks = (trackRows ?? []).map((t) => ({
      id: t.id as string,
      title: t.title as string | null,
      artist: t.artist as string | null,
      isrc: t.isrc as string | null,
      durationMs: t.duration_ms as number | null,
      bpm: t.bpm != null ? Number(t.bpm) : null,
      relativePath: t.relative_path as string,
      versionTags: (t.version_tags as string[]) ?? [],
      playCountSerato: (t.play_count_serato as number) ?? 0,
    }));
  }

  const requests: MatchRequest[] = (songs ?? []).map((s) => ({
    id: s.id as string,
    title: s.title as string,
    artist: (s.artist as string | null) ?? "",
    isrc: (s.isrc as string | null) ?? null,
    durationMs: (s.duration_ms as number | null) ?? null,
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
  if (rows.length) {
    const { error } = await admin.from("dj_prep_matches").insert(rows);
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
  if (autoRows.length) {
    await admin.from("dj_prep_selections").upsert(autoRows, {
      onConflict: "prep_run_id,planning_song_id",
    });
  }

  await admin
    .from("dj_prep_runs")
    .update({ matched_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", prepRunId);

  return { matchedSongs: matched.size, candidates: rows.length };
}

export async function setPrepDecision(
  admin: SupabaseClient,
  opts: {
    prepRunId: string;
    planningSongId: string;
    decision: "pick" | "skip" | "missing";
    trackId?: string | null;
  },
): Promise<void> {
  if (opts.decision === "pick" && !opts.trackId) {
    throw new Error("pick_requires_track");
  }
  const { error } = await admin.from("dj_prep_selections").upsert(
    {
      prep_run_id: opts.prepRunId,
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

export async function buildExportSelections(
  admin: SupabaseClient,
  prepRunId: string,
): Promise<ExportSelection[]> {
  const { data: sels } = await admin
    .from("dj_prep_selections")
    .select("planning_song_id, track_id, decision, sort_order")
    .eq("prep_run_id", prepRunId)
    .eq("decision", "pick")
    .order("sort_order");

  if (!sels?.length) return [];

  const trackIds = sels.map((s) => s.track_id as string).filter(Boolean);
  const songIds = sels.map((s) => s.planning_song_id as string);

  const [{ data: tracks }, { data: songs }] = await Promise.all([
    admin
      .from("dj_library_tracks")
      .select("id, relative_path, duration_ms, drive_id, dj_library_drives(id, volume_identity_hash, is_internal)")
      .in("id", trackIds),
    admin
      .from("planning_songs")
      .select("id, title, artist, must_play, sort_order, section_id")
      .in("id", songIds),
  ]);

  const trackMap = new Map((tracks ?? []).map((t) => [t.id as string, t]));
  const songMap = new Map((songs ?? []).map((s) => [s.id as string, s]));

  const ordered = [...sels].sort((a, b) => {
    const sa = songMap.get(a.planning_song_id as string);
    const sb = songMap.get(b.planning_song_id as string);
    const mustA = sa?.must_play ? 0 : 1;
    const mustB = sb?.must_play ? 0 : 1;
    if (mustA !== mustB) return mustA - mustB;
    return (a.sort_order as number) - (b.sort_order as number);
  });

  const out: ExportSelection[] = [];
  for (const sel of ordered) {
    const track = trackMap.get(sel.track_id as string);
    const song = songMap.get(sel.planning_song_id as string);
    if (!track || !song) continue;
    const drive = track.dj_library_drives as unknown as {
      id: string;
      volume_identity_hash: string;
      is_internal: boolean;
    } | null;
    if (!drive) continue;
    out.push({
      planningSongId: song.id as string,
      title: song.title as string,
      artist: (song.artist as string | null) ?? null,
      relativePath: track.relative_path as string,
      driveId: drive.id,
      volumeIdentityHash: drive.volume_identity_hash,
      isInternal: drive.is_internal,
      durationMs: (track.duration_ms as number | null) ?? null,
      mustPlay: Boolean(song.must_play),
    });
  }
  return out;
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
