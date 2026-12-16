# XOS Library Scanner (macOS)

Electron app that indexes DJ music libraries on a Mac and syncs **metadata only** to XOS. Audio files are never uploaded.

Default API host: `https://xos.xpressdjs.com` (override with `XOS_BASE_URL` or the in-app Server URL field).

## Requirements

- macOS 12+ (Apple Silicon or Intel)
- Node 20+
- An XOS staff account that can generate library pairing codes (Settings → Library)

## Build & run

```bash
cd apps/library-scanner
npm install
npm run build
npm run dev          # build + launch Electron
# or
npm start            # launch previously built dist/
```

### Scripts

| Script | Purpose |
| --- | --- |
| `npm test` | Shared-contract unit tests (`node:test`) |
| `npm run build` | Compile TypeScript → `dist/` + copy renderer assets |
| `npm run pack` | electron-builder directory build (`.app`) |
| `npm run dist` | Signed/notarized DMG+ZIP when credentials present |
| `npm run dist:unsigned` | Local unsigned `.app` (`CSC_IDENTITY_AUTO_DISCOVERY=false`) |

## Pair

1. In XOS open **Settings → Library** and create a pairing code for this Mac (format `ABCD-EFGH`, ~15 min TTL, single use).
2. Launch the scanner, enter the code, click **Pair**.
3. The app `POST`s `{ code, appVersion }` to `{XOS_BASE_URL}/api/library/pair`.
4. The returned device bearer token is stored in the **macOS Keychain** via `keytar` (service `com.xpressdjs.library-scanner`). A mode-0600 file fallback is used only if keytar is unavailable.

## Scan

1. **Add folders** — recursive walk of audio extensions from `shared/audioExt.ts`.
2. Skips AppleDouble `._*` files and other dotfiles.
3. Reads tags with `music-metadata` (≈2s per-file timeout). Failures become empty tags; the file is still indexed by path/size/mtime.
4. Resolves **drive identity** with `diskutil info` Volume UUID → `hashVolumeIdentity` (never sends absolute paths).
5. **Internal drive** paths are relative to `$HOME` (e.g. `Music/DJ/track.mp3`). External volumes use paths relative to `/Volumes/<Label>`.
6. Loads a hidden per-drive snapshot from app `userData/drive-snapshots/<identity>.xos-library-snapshot.json`, diffs with `shared/snapshot`, and `POST`s batches (≤1000 actions) to `/api/library/ingest` with `Authorization: Bearer <token>`. Each batch key is derived from a per-scan id + batch position + content, so network errors, 429 and 5xx are retried with the identical request and the server replays the stored result instead of applying it twice. The new snapshot is saved only after every batch was accepted, so a failed upload is simply resent on the next scan. The base URL must be `https://` (plain `http://` only for `localhost`).
7. Serato play history (automatic on every scan):
   - **Primary (Serato DJ Pro 5+):** read-only copy of `~/Library/Application Support/Serato/Library/master.sqlite` (+ `-wal`/`-shm` if present) into a temp dir, then query `history_entry` / `asset` / `location`. The live DB is never opened for writing; a busy/partial copy retries once, then skips with a warning. Location UUIDs come from `root.sqlite` (internal) or `<volume>/_Serato_/Library/location.sqlite` (external `serato_db` view) — these are **not** diskutil Volume UUIDs. `portable_id` values map to drive-relative paths (`Users/<name>/…` → home-relative; external paths stay volume-relative). Streaming / unmounted locations are skipped. Dedupe key `serato-db:<locationUuidHex>:<history_entry.id>` plus per-location high-water mark `seratoDbHwmByLocation` on the drive snapshot. `asset.dj_play_count` feeds `playCountSerato`.
   - **Fallback (older Serato):** binary `Sessions/*.session` under `~/Music/_Serato_/History` (or `/Volumes/<Label>/_Serato_/History`), optional `history.database`, and CSV exports. Community TLV format; unplayed / ≤30s plays dropped; `syncedPlayKeys` cursor for session/CSV dedupe.
   - Ingest batches are size-aware (8 MiB body cap) so a first-sync backfill of tens of thousands of plays splits cleanly. Other DJ apps use stub adapters in `shared/history.ts`.

## Export

1. Enter a Prep run UUID + name + format (`serato_crate` or `m3u8`).
2. App calls `POST /api/library/export` (or accepts an equivalent payload via IPC `export:writePayload`).
3. Writes:
   - **Serato `.crate`** (planned in `shared/exportPlan.ts`): one crate per drive. Internal tracks → `~/Music/_Serato_/Subcrates`, with paths relative to `/` (the home prefix, e.g. `Users/drew/`, is re-attached on the Mac; the server only has home-relative paths). Each connected external drive → `<drive>/_Serato_/Subcrates` with volume-relative paths. Drives are matched by volume identity hash; tracks on unplugged drives are skipped and reported, never written into another drive's crate.
   - **m3u8** → `~/Music/<name>.m3u8` with absolute local paths (so one playlist can span drives). The file stays on the Mac.

## Signing & notarization (Apple)

Production distribution needs an **Apple Developer ID Application** certificate and notarization.

1. Install the cert in Keychain Access (Developer ID Application: …).
2. Create an [app-specific password](https://appleid.apple.com) for your Apple ID.
3. Export before packing:

```bash
export CSC_NAME="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="TEAMID"
npm run dist
```

`electron-builder` will sign with hardened runtime + the entitlements in `build/entitlements.mac.plist`, then submit with `notarytool` when Apple credentials are present.

If credentials are missing, build unsigned for local testing:

```bash
npm run dist:unsigned
# equivalent:
CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack
```

Gatekeeper will block unsigned apps on other Macs until you right-click → Open (or sign/notarize).

## Tests

```bash
cd apps/library-scanner
npm test
```

Coverage (imports from `../shared`):

- `tests/paths.test.ts` — drive-relative path validation + volume identity hash
- `tests/crate.test.ts` — Serato crate byte-level round trip vs `tests/fixtures/sample.crate`
- `tests/snapshot.test.ts` — incremental snapshot diff / apply
- `tests/export-plan.test.ts` — crate/m3u8 placement and paths per drive
- `tests/sync-client.test.ts` — https base URL, retry with stable idempotency keys, snapshot saved only after upload
- `tests/normalize-match.test.ts` — title normalization + prep matching
- `tests/serato-session.test.ts` — binary `.session` fixtures (played/unplayed, UTF-16BE, corrupt, external paths, dedupe cursor)
- `tests/serato-sqlite.test.ts` — synthetic `master.sqlite` (played/unplayed/short, internal+external portable_ids, HWM, read-only, batch splitting)

## Repo integration

- Self-contained `package.json` — does **not** participate in the root Next.js build.
- Root `tsconfig.json` excludes `apps/library-scanner/{src,dist,out,release}` so `next build` / `tsc` ignore Electron sources.
- Shared contract is re-exported for the web app at `src/lib/library/shared.ts`.

## Rollback — migration `00255_dj_library_and_prep.sql`

Only if this migration was applied and must be undone. **Snapshot first** (`npm run db:snapshot`). Then in SQL editor:

```sql
-- Tables (dependents first)
drop table if exists public.dj_prep_exports cascade;
drop table if exists public.dj_prep_selections cascade;
drop table if exists public.dj_prep_matches cascade;
drop table if exists public.dj_prep_runs cascade;
drop table if exists public.dj_library_ingest_batches cascade;
drop table if exists public.dj_library_play_history cascade;
drop table if exists public.dj_library_tracks cascade;
drop table if exists public.dj_library_folders cascade;
drop table if exists public.dj_library_drives cascade;
drop table if exists public.dj_library_device_tokens cascade;
drop table if exists public.dj_library_pairing_codes cascade;
drop table if exists public.dj_library_devices cascade;

-- Functions
drop function if exists public.xos_owns_library_employee(uuid);
drop function if exists public.xos_is_library_admin();
drop function if exists public.xos_library_employee_id();
```

Do **not** apply or roll back migrations from this app; Drew reviews SQL against prod.

## Layout

```
apps/library-scanner/
  shared/          # contract used by Electron + Next
  src/main/        # Electron main (pair, scan, ingest, export, drive id)
  src/preload/
  src/renderer/    # simple BrowserWindow UI
  tests/
  build/           # mac entitlements
```
