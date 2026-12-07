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

async function ensureDrive(
  admin: SupabaseClient,
  deviceId: string,
  volumeIdentity: string,
  label: string,
  isInternal: boolean,
  watermark?: string,
): Promise<string> {
  const volumeIdentityHash = await hashVolumeIdentity(volumeIdentity);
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
        last_scanned_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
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
      last_scanned_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "drive_insert_failed");
  return data.id as string;
}

async function applySongUpdate(
  admin: SupabaseClient,
  driveId: string,
  action: SongUpdateAction,
): Promise<void> {
  const pathCheck = validateDriveRelativePath(action.relativePath);
  if (!pathCheck.ok) throw new Error(pathCheck.reason);

  const row = {
    drive_id: driveId,
    relative_path: pathCheck.path,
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
    last_seen_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const { data: track, error } = await admin
    .from("dj_library_tracks")
    .upsert(row, { onConflict: "drive_id,relative_path" })
    .select("id")
    .single();
  if (error || !track) throw new Error(error?.message ?? "track_upsert_failed");

  for (const play of action.plays ?? []) {
    await admin.from("dj_library_play_history").upsert(
      {
        track_id: track.id,
        source_app: play.sourceApp,
        played_at: play.playedAt,
        duration_sec: play.durationSec,
      },
      { onConflict: "track_id,source_app,played_at", ignoreDuplicates: true },
    );
  }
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

  // Reject absolute / traversal in every action path again at the edge
  for (const action of req.actions) {
    const check = validateDriveRelativePath(action.relativePath);
    if (!check.ok) {
      return { ok: false, status: 400, error: "invalid_path", issues: [check.reason] };
    }
  }

  const driveCache = new Map<string, string>();
  let accepted = 0;

  try {
    for (const action of req.actions) {
      if (action.type === "songUpdate") {
        const key = action.driveVolumeIdentity;
        let driveId = driveCache.get(key);
        if (!driveId) {
          driveId = await ensureDrive(
            admin,
            auth.deviceId,
            action.driveVolumeIdentity,
            action.driveLabel,
            action.isInternal ?? false,
            req.snapshotWatermark,
          );
          driveCache.set(key, driveId);
        }
        await applySongUpdate(admin, driveId, action);
        accepted += 1;
      } else if (action.type === "songRemoval") {
        const volumeIdentityHash = await hashVolumeIdentity(action.driveVolumeIdentity);
        const { data: drive } = await admin
          .from("dj_library_drives")
          .select("id")
          .eq("device_id", auth.deviceId)
          .eq("volume_identity_hash", volumeIdentityHash)
          .maybeSingle();
        if (drive) {
          const pathCheck = validateDriveRelativePath(action.relativePath);
          if (pathCheck.ok) {
            await admin
              .from("dj_library_tracks")
              .update({
                present: false,
                removed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq("drive_id", drive.id)
              .eq("relative_path", pathCheck.path);
            accepted += 1;
          }
        }
      } else if (action.type === "folderRemoval") {
        const volumeIdentityHash = await hashVolumeIdentity(action.driveVolumeIdentity);
        const { data: drive } = await admin
          .from("dj_library_drives")
          .select("id")
          .eq("device_id", auth.deviceId)
          .eq("volume_identity_hash", volumeIdentityHash)
          .maybeSingle();
        if (drive) {
          const pathCheck = validateDriveRelativePath(action.relativePath);
          if (pathCheck.ok) {
            const prefix = pathCheck.path.endsWith("/") ? pathCheck.path : `${pathCheck.path}/`;
            await admin
              .from("dj_library_folders")
              .update({ removed_at: new Date().toISOString() })
              .eq("drive_id", drive.id)
              .eq("relative_path", pathCheck.path);
            await admin
              .from("dj_library_tracks")
              .update({
                present: false,
                removed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq("drive_id", drive.id)
              .like("relative_path", `${prefix}%`);
            accepted += 1;
          }
        }
      }
    }
  } catch (e) {
    return { ok: false, status: 500, error: e instanceof Error ? e.message : "ingest_failed" };
  }

  if (req.hostname || req.appVersion) {
    await admin
      .from("dj_library_devices")
      .update({
        hostname: req.hostname ?? undefined,
        app_version: req.appVersion ?? undefined,
        last_seen_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", auth.deviceId);
  }

  const result: IngestResult = {
    accepted,
    drives: driveCache.size,
    idempotent: false,
  };

  await admin.from("dj_library_ingest_batches").insert({
    device_id: auth.deviceId,
    token_id: auth.tokenId,
    idempotency_key: req.idempotencyKey,
    request_hash: requestHash,
    response: result,
    action_count: req.actions.length,
  });

  return { ok: true, result };
}
