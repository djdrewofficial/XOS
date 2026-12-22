import { z } from "zod";
import { validateDriveRelativePath } from "./paths";

export const LIBRARY_SCOPES = ["library.ingest", "library.read_own", "prep.export"] as const;
export type LibraryScope = (typeof LIBRARY_SCOPES)[number];

export const AUDIO_CODECS = z.string().max(40).optional().nullable();

/** Validate + NFC-normalize so NFD disk paths and NFC Serato paths upsert as one. */
const relativePathField = z
  .string()
  .min(1)
  .max(1200)
  .transform((val, ctx) => {
    const result = validateDriveRelativePath(val);
    if (!result.ok) {
      ctx.addIssue({ code: "custom", message: result.reason });
      return z.NEVER;
    }
    return result.path;
  });

export const songUpdateActionSchema = z.object({
  type: z.literal("songUpdate"),
  driveVolumeIdentity: z.string().min(8).max(200),
  driveLabel: z.string().min(1).max(120),
  isInternal: z.boolean().optional().default(false),
  relativePath: relativePathField,
  title: z.string().max(500).optional().nullable(),
  artist: z.string().max(500).optional().nullable(),
  album: z.string().max(500).optional().nullable(),
  genre: z.string().max(200).optional().nullable(),
  key: z.string().max(40).optional().nullable(),
  bpm: z.number().min(0).max(400).optional().nullable(),
  durationMs: z.number().int().min(0).max(86_400_000).optional().nullable(),
  bitrate: z.number().int().min(0).max(10_000_000).optional().nullable(),
  codec: AUDIO_CODECS,
  sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().nullable(),
  isrc: z.string().max(20).optional().nullable(),
  contentHash: z.string().regex(/^[0-9a-f]{32,128}$/).optional().nullable(),
  versionTags: z.array(z.string().max(40)).max(20).optional().default([]),
  playCountSerato: z.number().int().min(0).max(1_000_000).optional().default(0),
  playCountRekordbox: z.number().int().min(0).max(1_000_000).optional().default(0),
  playCountEngine: z.number().int().min(0).max(1_000_000).optional().default(0),
  playCountTraktor: z.number().int().min(0).max(1_000_000).optional().default(0),
  plays: z
    .array(
      z.object({
        sourceApp: z.enum(["serato", "rekordbox", "engine", "traktor", "other"]).default("serato"),
        playedAt: z.string().datetime({ offset: true }),
        // Accept long plays from buggy Serato end_times; clamp for storage.
        durationSec: z
          .number()
          .int()
          .min(31)
          .transform((n) => Math.min(n, 86_400)),
      }),
    )
    .max(50)
    .optional()
    .default([]),
});

export const songRemovalActionSchema = z.object({
  type: z.literal("songRemoval"),
  driveVolumeIdentity: z.string().min(8).max(200),
  relativePath: relativePathField,
});

export const folderRemovalActionSchema = z.object({
  type: z.literal("folderRemoval"),
  driveVolumeIdentity: z.string().min(8).max(200),
  relativePath: relativePathField,
});

export const ingestActionSchema = z.discriminatedUnion("type", [
  songUpdateActionSchema,
  songRemovalActionSchema,
  folderRemovalActionSchema,
]);

export const ingestRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(200),
  appVersion: z.string().max(40).optional(),
  snapshotWatermark: z.string().max(200).optional(),
  actions: z.array(ingestActionSchema).min(1).max(1000),
});

export type IngestRequest = z.infer<typeof ingestRequestSchema>;
export type IngestAction = z.infer<typeof ingestActionSchema>;
export type SongUpdateAction = z.infer<typeof songUpdateActionSchema>;

/** Raised from 2 MiB so a Serato 5+ first-sync play backfill (~50 plays/action) fits. */
export const MAX_INGEST_BODY_BYTES = 8 * 1024 * 1024;

export function parseIngestRequest(body: unknown):
  | { ok: true; data: IngestRequest }
  | { ok: false; error: string; issues?: string[] } {
  const parsed = ingestRequestSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      error: "invalid_schema",
      issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 20),
    };
  }
  return { ok: true, data: parsed.data };
}
