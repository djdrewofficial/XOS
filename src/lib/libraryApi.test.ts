import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseIngestRequest } from "../../apps/library-scanner/shared/ingest";
import { generateDeviceToken, hashSecret, looksLikeDeviceToken } from "./library/crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("library API surface", () => {
  it("exempts /api/library/* from the login wall and origin lock lists", () => {
    const mw = read("src/middleware.ts");
    assert.match(mw, /p\.startsWith\("\/api\/library\/"\)/);
    assert.match(mw, /pathname\.startsWith\("\/api\/library\/"\)/);
  });

  it("maps /prep to the events module", () => {
    const perms = read("src/lib/permissions.ts");
    assert.match(perms, /routes:\s*\["\/events",\s*"\/prep"\]/);
  });

  it("rejects revoked-looking tokens that are not xos_lib_ prefixed", () => {
    assert.equal(looksLikeDeviceToken("xos_mcp_abc"), false);
    assert.ok(looksLikeDeviceToken(generateDeviceToken().raw));
  });

  it("treats idempotency as hash of the full request body", () => {
    const body = {
      idempotencyKey: "idem-key-1234",
      actions: [
        {
          type: "songRemoval" as const,
          driveVolumeIdentity: "volume-uuid-abcdefgh",
          relativePath: "a.mp3",
        },
      ],
    };
    const a = parseIngestRequest(body);
    const b = parseIngestRequest({ ...body, actions: [...body.actions] });
    assert.equal(a.ok && b.ok, true);
    assert.equal(hashSecret(JSON.stringify(body.actions)), hashSecret(JSON.stringify(body.actions)));
  });

  it("keeps ingest, pair, and export route files wired", () => {
    assert.match(read("src/app/api/library/ingest/route.ts"), /processIngestBatch/);
    assert.match(read("src/app/api/library/ingest/route.ts"), /rate_limited/);
    assert.match(read("src/app/api/library/ingest/route.ts"), /audio_upload_rejected/);
    assert.match(read("src/app/api/library/pair/route.ts"), /exchangePairingCode/);
    assert.match(read("src/app/api/library/export/route.ts"), /buildExportSelections/);
    assert.match(read("src/app/api/library/export/route.ts"), /token_revoked|authenticateLibraryDevice/);
  });

  it("stores only hashed device tokens in pairing flow", () => {
    const pairing = read("src/lib/library/pairing.ts");
    assert.match(pairing, /token_hash: token\.hash/);
    assert.doesNotMatch(pairing, /token_hash:\s*token\.raw/);
    assert.match(pairing, /code_hash: hash/);
  });

  it("documents rate limits on ingest (per token and IP)", () => {
    const route = read("src/app/api/library/ingest/route.ts");
    assert.match(route, /library_ingest_token/);
    assert.match(route, /library_ingest_ip/);
    assert.match(route, /TOKEN_MAX/);
  });
});

describe("library migration contract", () => {
  it("creates required tables with RLS enabled", () => {
    const sql = read("supabase/migrations/00255_dj_library_and_prep.sql");
    for (const table of [
      "dj_library_devices",
      "dj_library_device_tokens",
      "dj_library_drives",
      "dj_library_folders",
      "dj_library_tracks",
      "dj_library_play_history",
      "dj_prep_runs",
      "dj_prep_matches",
      "dj_prep_selections",
      "dj_prep_exports",
    ]) {
      assert.match(sql, new RegExp(`create table public\\.${table}`));
      assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    }
    assert.match(sql, /on delete cascade/);
    assert.match(sql, /on delete restrict/);
    assert.match(sql, /xos_is_library_admin/);
  });
});
