import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseIngestRequest, MAX_INGEST_BODY_BYTES } from "../../apps/library-scanner/shared/ingest";
import {
  generateDeviceToken,
  generatePairingCode,
  hashSecret,
  looksLikeDeviceToken,
  normalizePairingCode,
  secretsEqual,
  sha256Json,
} from "./library/crypto";

describe("library ingest schema", () => {
  it("accepts a valid songUpdate batch", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-0001-aaaa",
      actions: [
        {
          type: "songUpdate",
          driveVolumeIdentity: "volume-uuid-12345678",
          driveLabel: "Music SSD",
          relativePath: "Pop/track.mp3",
          title: "Track",
          artist: "Artist",
          durationMs: 180000,
          playCountSerato: 3,
        },
      ],
    });
    assert.equal(parsed.ok, true);
  });

  it("rejects absolute paths in actions", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-0002-bbbb",
      actions: [
        {
          type: "songUpdate",
          driveVolumeIdentity: "volume-uuid-12345678",
          driveLabel: "Music SSD",
          relativePath: "/Users/drew/Music/a.mp3",
          title: "A",
        },
      ],
    });
    assert.equal(parsed.ok, false);
  });

  it("NFC-normalizes relative paths in the parsed ingest body", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-nfc-0001",
      actions: [
        {
          type: "songUpdate",
          driveVolumeIdentity: "volume-uuid-12345678",
          driveLabel: "Music SSD",
          relativePath: "Pop/Cafe\u0301/track.mp3",
          title: "Track",
        },
      ],
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.data.actions[0]!.relativePath, "Pop/Caf\u00e9/track.mp3");
    }
  });

  it("rejects batches over 1000 actions", () => {
    const actions = Array.from({ length: 1001 }, (_, i) => ({
      type: "songRemoval" as const,
      driveVolumeIdentity: "volume-uuid-12345678",
      relativePath: `f/${i}.mp3`,
    }));
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-0003-cccc",
      actions,
    });
    assert.equal(parsed.ok, false);
  });

  it("documents the hard body cap", () => {
    assert.equal(MAX_INGEST_BODY_BYTES, 8 * 1024 * 1024);
  });

  it("clamps absurd play durations to 86400 instead of rejecting the batch", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-clamp-148687",
      actions: [
        {
          type: "songUpdate",
          driveVolumeIdentity: "volume-uuid-12345678",
          driveLabel: "Music SSD",
          relativePath: "Pop/track.mp3",
          plays: [
            {
              sourceApp: "serato",
              playedAt: "2026-05-01T20:00:00.000Z",
              durationSec: 148_687,
            },
          ],
        },
      ],
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const action = parsed.data.actions[0];
    assert.equal(action?.type, "songUpdate");
    if (action?.type !== "songUpdate") return;
    assert.equal(action.plays[0]?.durationSec, 86_400);
  });

  it("still rejects plays shorter than 31 seconds", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "batch-short-play",
      actions: [
        {
          type: "songUpdate",
          driveVolumeIdentity: "volume-uuid-12345678",
          driveLabel: "Music SSD",
          relativePath: "Pop/track.mp3",
          plays: [
            {
              sourceApp: "serato",
              playedAt: "2026-05-01T20:00:00.000Z",
              durationSec: 30,
            },
          ],
        },
      ],
    });
    assert.equal(parsed.ok, false);
  });
});

describe("library device token crypto", () => {
  it("hashes tokens and never equates different secrets", () => {
    const a = generateDeviceToken();
    assert.ok(looksLikeDeviceToken(a.raw));
    assert.equal(a.hash, hashSecret(a.raw));
    assert.equal(secretsEqual(a.hash, hashSecret(a.raw)), true);
    assert.equal(secretsEqual(a.hash, hashSecret(a.raw + "x")), false);
  });

  it("normalizes pairing codes", () => {
    const { raw, hash } = generatePairingCode();
    assert.match(raw, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(hashSecret(normalizePairingCode(raw.toLowerCase())), hash);
  });

  it("stable-hashes ingest bodies for idempotency", () => {
    assert.equal(sha256Json({ b: 1, a: 2 }), sha256Json({ a: 2, b: 1 }));
    assert.notEqual(sha256Json({ a: 1 }), sha256Json({ a: 2 }));
  });
});
