import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashVolumeIdentity, parseIngestRequest, validateDriveRelativePath, type IngestRequest, type SongUpdateAction } from "./shared";
import { sha256Json } from "./crypto";
import type { LibraryDeviceAuth } from "./deviceAuth";

export type IngestResult = {
  accepted: number;
  drives: number;
  idempotent: boolean;
};

/** Rows per bulk upsert (request body, so no URL limit). */
const UPSERT_CHUNK = 500;
/** Max characters of paths packed into one `in.(…)` URL filter. */
const PATH_FILTER_BUDGET = 6000;

/** Escape LIKE metacharacters so folder names with `_` or `%` match literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function pathChunks(paths: string[]): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const p of paths) {
    const cost = encodeURIComponent(p).length + 3;
    if (cur.length && len + cost > PATH_FILTER_BUDGET) {
      out.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(p);
    len += cost;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function ensureDrive(
  admin: SupabaseClient,
  deviceId: string,
  volumeIdentity: string,
  label: string,
  isInternal: boolean,
  watermark?: string,
): Promise<string> {
  const volumeIdentityHash = await hashVolumeIdentity(volumeIdentity);
  const now = new Date().toISOString();
  const { data: existing } = await admin
    .from("dj_library_drives")
    .select("id")
    .eq("device_id", deviceId)
    .eq("volume_identity_hash", volumeIdentityHash)
    .maybeSingle();
  if (existing?.id) {
    await admin
      .from("dj_library_drives")
      .update({
        label,
        is_internal: isInternal,
        snapshot_watermark: watermark ?? null,
        last_scanned_at: now,
        updated_at: now,
      })
      .eq("id", existing.id);
    return existing.id as string;
  }
  const { data, error } = await admin
    .from("dj_library_drives")
    .insert({
      device_id: deviceId,
      volume_identity_hash: volumeIdentityHash,
      label,
      is_internal: isInternal,
      snapshot_watermark: watermark ?? null,
      last_scanned_at: now,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "drive_insert_failed");
  return data.id as string;
}

async function findDrive(
  admin: SupabaseClient,
  deviceId: string,
  volumeIdentity: string,
): Promise<string | null> {
  const { data } = await admin
    .from("dj_library_drives")
    .select("id")
    .eq("device_id", deviceId)
    .eq("volume_identity_hash", await hashVolumeIdentity(volumeIdentity))
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

function trackRow(driveId: string, path: string, action: SongUpdateAction, now: string) {
  return {
    drive_id: driveId,
    relative_path: path,
    title: action.title ?? null,
    artist: action.artist ?? null,
    album: action.album ?? null,
    genre: action.genre ?? null,
    musical_key: action.key ?? null,
    bpm: action.bpm ?? null,
    duration_ms: action.durationMs ?? null,
    bitrate: action.bitrate ?? null,
    codec: action.codec ?? null,
    size_bytes: action.sizeBytes ?? null,
    isrc: action.isrc ?? null,
    content_hash: action.contentHash ?? null,
    version_tags: action.versionTags ?? [],
    play_count_serato: action.playCountSerato ?? 0,
    play_count_rekordbox: action.playCountRekordbox ?? 0,
    play_count_engine: action.playCountEngine ?? 0,
    play_count_traktor: action.playCountTraktor ?? 0,
    present: true,
    removed_at: null,
    last_seen_at: now,
    updated_at: now,
  };
}

export async function processIngestBatch(
  admin: SupabaseClient,
  auth: LibraryDeviceAuth,
  body: unknown,
): Promise<{ ok: true; result: IngestResult } | { ok: false; status: number; error: string; issues?: string[] }> {
  const parsed = parseIngestRequest(body);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error, issues: parsed.issues };
  }
  const req: IngestRequest = parsed.data;
  const requestHash = sha256Json(req);

  const { data: prior } = await admin
    .from("dj_library_ingest_batches")
    .select("id, request_hash, response")
    .eq("device_id", auth.deviceId)
    .eq("idempotency_key", req.idempotencyKey)
    .maybeSingle();

  if (prior) {
    if (prior.request_hash !== requestHash) {
      return { ok: false, status: 409, error: "idempotency_key_reuse" };
    }
    return {
      ok: true,
      result: { ...(prior.response as IngestResult), idempotent: true },
    };
  }

  const paths = new Map<(typeof req.actions)[number], string>();
  for (const action of req.actions) {
    const check = validateDriveRelativePath(action.relativePath);
    if (!check.ok) {
      return { ok: false, status: 400, error: "invalid_path", issues: [check.reason] };
    }
    paths.set(action, check.path);
  }

  const now = new Date().toISOString();
  const upsertDrives = new Map<string, string>();
  let accepted = 0;

  try {
    // Song updates: one drive lookup per volume, then bulk upserts.
    const trackRows = new Map<string, ReturnType<typeof trackRow>>();
    const playsByKey = new Map<string, SongUpdateAction["plays"]>();
    for (const action of req.actions) {
      if (action.type !== "songUpdate") continue;
      let driveId = upsertDrives.get(action.driveVolumeIdentity);
      if (!driveId) {
        driveId = await ensureDrive(
          admin,
          auth.deviceId,
          action.driveVolumeIdentity,
          action.driveLabel,
          action.isInternal ?? false,
          req.snapshotWatermark,
        );
        upsertDrives.set(action.driveVolumeIdentity, driveId);
      }
      const path = paths.get(action)!;
      const key = `${driveId}\u0000${path}`;
      trackRows.set(key, trackRow(driveId, path, action, now));
      // Scanner may split one song's plays into multiple songUpdate actions
      // (≤50 plays each); append so later chunks do not drop earlier ones.
      if (action.plays?.length) {
        const prior = playsByKey.get(key);
        playsByKey.set(key, prior?.length ? [...prior, ...action.plays] : action.plays);
      }
      accepted += 1;
    }

    const trackIds = new Map<string, string>();
    for (const part of chunks([...trackRows.values()], UPSERT_CHUNK)) {
      const { data, error } = await admin
        .from("dj_library_tracks")
        .upsert(part, { onConflict: "drive_id,relative_path" })
        .select("id, drive_id, relative_path");
      if (error) throw new Error(error.message);
      for (const t of data ?? []) {
        trackIds.set(`${t.drive_id}\u0000${t.relative_path}`, t.id as string);
      }
    }

    const playRows: Record<string, unknown>[] = [];
    for (const [key, plays] of playsByKey) {
      const trackId = trackIds.get(key);
      if (!trackId) continue;
      for (const play of plays ?? []) {
        playRows.push({
          track_id: trackId,
          source_app: play.sourceApp,
          played_at: play.playedAt,
          duration_sec: play.durationSec,
        });
      }
    }
    for (const part of chunks(playRows, UPSERT_CHUNK)) {
      const { error } = await admin
        .from("dj_library_play_history")
        .upsert(part, { onConflict: "track_id,source_app,played_at", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    }

    // Removals never create drives; unknown volumes are ignored.
    const knownDrives = new Map<string, string | null>(upsertDrives);
    const driveFor = async (identity: string) => {
      if (!knownDrives.has(identity)) knownDrives.set(identity, await findDrive(admin, auth.deviceId, identity));
      return knownDrives.get(identity) ?? null;
    };

    const removalPaths = new Map<string, string[]>();
    for (const action of req.actions) {
      if (action.type !== "songRemoval") continue;
      const driveId = await driveFor(action.driveVolumeIdentity);
      if (!driveId) continue;
      const list = removalPaths.get(driveId) ?? [];
      list.push(paths.get(action)!);
      removalPaths.set(driveId, list);
      accepted += 1;
    }
    for (const [driveId, list] of removalPaths) {
      // supabase-js does not escape `"` or `\` inside in.(…) values; send those one by one.
      const awkward = list.filter((p) => /["\\]/.test(p));
      for (const p of awkward) {
        const { error } = await admin
          .from("dj_library_tracks")
          .update({ present: false, removed_at: now, updated_at: now })
          .eq("drive_id", driveId)
          .eq("relative_path", p);
        if (error) throw new Error(error.message);
      }
      for (const part of pathChunks(list.filter((p) => !/["\\]/.test(p)))) {
        const { error } = await admin
          .from("dj_library_tracks")
          .update({ present: false, removed_at: now, updated_at: now })
          .eq("drive_id", driveId)
          .in("relative_path", part);
        if (error) throw new Error(error.message);
      }
    }

    for (const action of req.actions) {
      if (action.type !== "folderRemoval") continue;
      const driveId = await driveFor(action.driveVolumeIdentity);
      if (!driveId) continue;
      const folder = paths.get(action)!;
      await admin
        .from("dj_library_folders")
        .update({ removed_at: now })
        .eq("drive_id", driveId)
        .eq("relative_path", folder);
      const { error } = await admin
        .from("dj_library_tracks")
        .update({ present: false, removed_at: now, updated_at: now })
        .eq("drive_id", driveId)
        .like("relative_path", `${escapeLike(folder)}/%`);
      if (error) throw new Error(error.message);
      accepted += 1;
    }
  } catch (e) {
    return { ok: false, status: 500, error: e instanceof Error ? e.message : "ingest_failed" };
  }

  if (req.appVersion) {
    await admin
      .from("dj_library_devices")
      .update({
        app_version: req.appVersion,
        last_seen_at: now,
        updated_at: now,
      })
      .eq("id", auth.deviceId);
  }

  const result: IngestResult = {
    accepted,
    drives: upsertDrives.size,
    idempotent: false,
  };

  await admin.from("dj_library_ingest_batches").upsert(
    {
      device_id: auth.deviceId,
      token_id: auth.tokenId,
      idempotency_key: req.idempotencyKey,
      request_hash: requestHash,
      response: result,
      action_count: req.actions.length,
    },
    { onConflict: "device_id,idempotency_key", ignoreDuplicates: true },
  );

  return { ok: true, result };
}
