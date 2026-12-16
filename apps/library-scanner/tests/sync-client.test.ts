import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { IngestAction } from "../shared/ingest.ts";
import {
  batchIdempotencyKey,
  ingestBatches,
  isSafeExternalUrl,
  normalizeBaseUrl,
  syncScanResults,
} from "../shared/syncClient.ts";

const removal = (relativePath: string): IngestAction => ({
  type: "songRemoval",
  driveVolumeIdentity: "a".repeat(64),
  relativePath,
});

function fakeFetch(statuses: (number | "throw")[]) {
  const calls: { url: string; body: string; auth: string | undefined }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: String(init.body),
      auth: (init.headers as Record<string, string>).Authorization,
    });
    const next = statuses.shift() ?? 200;
    if (next === "throw") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(next === 200 ? { ok: true } : { error: `e${next}` }), {
      status: next,
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const base = {
  baseUrl: "https://xos.example.com",
  token: "tok",
  scanId: "scan-1",
  appVersion: "0.1.0",
  sleep: async () => {},
};

describe("base URL handling", () => {
  it("accepts https and local dev, returns the origin", () => {
    assert.equal(normalizeBaseUrl("https://xos.xpressdjs.com/"), "https://xos.xpressdjs.com");
    assert.equal(normalizeBaseUrl(" https://xos.xpressdjs.com/some/path "), "https://xos.xpressdjs.com");
    assert.equal(normalizeBaseUrl("http://localhost:3000"), "http://localhost:3000");
    assert.equal(normalizeBaseUrl("http://127.0.0.1:3000/"), "http://127.0.0.1:3000");
  });

  it("refuses plain http to a remote host, other schemes, and embedded credentials", () => {
    assert.throws(() => normalizeBaseUrl("http://xos.xpressdjs.com"), /https/);
    assert.throws(() => normalizeBaseUrl("http://localhost.evil.com"), /https/);
    assert.throws(() => normalizeBaseUrl("file:///etc/passwd"), /https/);
    assert.throws(() => normalizeBaseUrl("https://u:p@xos.xpressdjs.com"), /invalid/);
    assert.throws(() => normalizeBaseUrl("not a url"), /invalid/);
  });

  it("only opens https links externally", () => {
    assert.equal(isSafeExternalUrl("https://xos.xpressdjs.com/account/library"), true);
    assert.equal(isSafeExternalUrl("file:///Applications/Calculator.app"), false);
    assert.equal(isSafeExternalUrl("smb://host/share"), false);
    assert.equal(isSafeExternalUrl("javascript:alert(1)"), false);
  });
});

describe("ingest batches", () => {
  it("retries network errors, 429 and 5xx with the identical body and key", async () => {
    const { impl, calls } = fakeFetch(["throw", 429, 503, 200]);
    const res = await ingestBatches({
      ...base,
      actions: [removal("a.mp3")],
      batchSize: 1000,
      fetchImpl: impl,
    });
    assert.equal(res.batches, 1);
    assert.equal(calls.length, 4);
    assert.equal(new Set(calls.map((c) => c.body)).size, 1, "retries must resend the same payload");
    assert.equal(calls[0].url, "https://xos.example.com/api/library/ingest");
    assert.equal(calls[0].auth, "Bearer tok");
  });

  it("does not retry client errors", async () => {
    const { impl, calls } = fakeFetch([400]);
    await assert.rejects(
      ingestBatches({ ...base, actions: [removal("a.mp3")], batchSize: 1000, fetchImpl: impl }),
      /e400/,
    );
    assert.equal(calls.length, 1);
  });

  it("surfaces the first server validation issue in the error message", async () => {
    const impl = (async () =>
      new Response(
        JSON.stringify({
          error: "invalid_schema",
          issues: ["actions.0.plays.0.durationSec: Number must be less than or equal to 86400"],
        }),
        { status: 400 },
      )) as unknown as typeof fetch;
    await assert.rejects(
      ingestBatches({ ...base, actions: [removal("a.mp3")], batchSize: 1000, fetchImpl: impl }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /invalid_schema/);
        assert.match(err.message, /durationSec/);
        return true;
      },
    );
  });

  it("gives up after maxAttempts", async () => {
    const { impl, calls } = fakeFetch([500, 500, 500]);
    await assert.rejects(
      ingestBatches({ ...base, actions: [removal("a.mp3")], batchSize: 1000, fetchImpl: impl, maxAttempts: 3 }),
      /e500/,
    );
    assert.equal(calls.length, 3);
  });

  it("keys are stable within a scan and differ across scans and batch positions", async () => {
    const actions = [removal("a.mp3")];
    assert.equal(batchIdempotencyKey("s1", 0, actions), batchIdempotencyKey("s1", 0, actions));
    assert.notEqual(batchIdempotencyKey("s1", 0, actions), batchIdempotencyKey("s2", 0, actions));
    assert.notEqual(batchIdempotencyKey("s1", 0, actions), batchIdempotencyKey("s1", 1, actions));
    assert.ok(batchIdempotencyKey("s1", 0, actions).length <= 128);
  });

  it("splits into batches of batchSize", async () => {
    const { impl, calls } = fakeFetch([]);
    const res = await ingestBatches({
      ...base,
      actions: [removal("a.mp3"), removal("b.mp3"), removal("c.mp3")],
      batchSize: 2,
      fetchImpl: impl,
    });
    assert.equal(res.batches, 2);
    assert.equal(res.accepted, 3);
    assert.deepEqual(
      calls.map((c) => (JSON.parse(c.body) as { actions: unknown[] }).actions.length),
      [2, 1],
    );
  });

  it("refuses to send the token to an insecure base URL", async () => {
    const { impl, calls } = fakeFetch([]);
    await assert.rejects(
      ingestBatches({ ...base, baseUrl: "http://evil.example", actions: [removal("a")], batchSize: 10, fetchImpl: impl }),
      /https/,
    );
    assert.equal(calls.length, 0);
  });
});

describe("snapshot persistence", () => {
  it("does not save snapshots when the upload fails, so the next scan resends", async () => {
    const saved: string[] = [];
    await assert.rejects(
      syncScanResults(
        [{ actions: [removal("a.mp3")], nextSnapshot: "drive-1" }],
        async () => {
          throw new Error("ingest_failed");
        },
        (s) => saved.push(s),
      ),
    );
    assert.deepEqual(saved, []);
  });

  it("saves every drive's snapshot after a successful upload (and when nothing changed)", async () => {
    const saved: string[] = [];
    let sent = 0;
    await syncScanResults(
      [
        { actions: [removal("a.mp3")], nextSnapshot: "drive-1" },
        { actions: [], nextSnapshot: "drive-2" },
      ],
      async (a) => {
        sent += a.length;
      },
      (s) => saved.push(s),
    );
    assert.equal(sent, 1);
    assert.deepEqual(saved, ["drive-1", "drive-2"]);
  });
});
