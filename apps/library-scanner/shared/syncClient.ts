/** Network-facing helpers for the scanner that must stay testable without Electron. */

import { createHash } from "node:crypto";
import { MAX_INGEST_BODY_BYTES, type IngestAction, type IngestRequest } from "./ingest";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * The device token is sent to whatever base URL is configured, so only accept
 * https origins (plain http only for a local dev server). Returns the origin.
 */
export function normalizeBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    throw new Error("invalid_base_url");
  }
  if (url.username || url.password) throw new Error("invalid_base_url");
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("base_url_must_be_https");
  }
  return url.origin;
}

/** Links opened from the app window go to the system browser: https only. */
export function isSafeExternalUrl(input: string): boolean {
  try {
    return new URL(input).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Stable per scan attempt and batch position, so a retried POST is recognised
 * by the server as the same batch. Not content-only: an identical batch sent
 * by a later scan (e.g. the same file removed again) must not be dropped.
 */
export function batchIdempotencyKey(scanId: string, index: number, actions: IngestAction[]): string {
  const hash = createHash("sha256");
  hash.update(`${scanId}\n${index}\n`);
  hash.update(JSON.stringify(actions));
  return `ingest-${hash.digest("hex").slice(0, 40)}`;
}

export class IngestHttpError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = "IngestHttpError";
    this.status = status;
    this.body = body;
  }
}

function isRetryable(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

export type IngestBatchesOptions = {
  baseUrl: string;
  token: string;
  actions: IngestAction[];
  scanId: string;
  appVersion: string;
  batchSize: number;
  snapshotWatermark?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
};

/**
 * Split actions so each POST stays under the server body cap and action limit.
 * Play-heavy Serato backfills can otherwise exceed MAX_INGEST_BODY_BYTES.
 */
export function splitIngestBatches(
  actions: IngestAction[],
  batchSize: number,
  maxBodyBytes = MAX_INGEST_BODY_BYTES,
): IngestAction[][] {
  const out: IngestAction[][] = [];
  let cur: IngestAction[] = [];
  let curBytes = 2; // []
  const overhead = 256; // idempotencyKey / appVersion / watermark envelope
  const limit = Math.max(32_768, maxBodyBytes - overhead);

  for (const action of actions) {
    const size = Buffer.byteLength(JSON.stringify(action), "utf8") + 1;
    const wouldExceed =
      cur.length > 0 && (cur.length >= batchSize || curBytes + size > limit);
    if (wouldExceed) {
      out.push(cur);
      cur = [];
      curBytes = 2;
    }
    cur.push(action);
    curBytes += size;
  }
  if (cur.length) out.push(cur);
  return out;
}

export async function ingestBatches(
  opts: IngestBatchesOptions,
): Promise<{ batches: number; accepted: number; raw: unknown[] }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = opts.maxAttempts ?? 5;
  const root = normalizeBaseUrl(opts.baseUrl);
  const raw: unknown[] = [];
  let accepted = 0;
  let batches = 0;

  const slices = splitIngestBatches(opts.actions, opts.batchSize);
  for (let index = 0; index < slices.length; index++) {
    const slice = slices[index]!;
    const body = JSON.stringify({
      idempotencyKey: batchIdempotencyKey(opts.scanId, index, slice),
      appVersion: opts.appVersion,
      snapshotWatermark: opts.snapshotWatermark,
      actions: slice,
    } satisfies IngestRequest);

    for (let attempt = 1; ; attempt++) {
      let status = 0;
      let parsed: unknown = {};
      try {
        const res = await doFetch(`${root}/api/library/ingest`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body,
        });
        status = res.status;
        parsed = await res.json().catch(() => ({}));
        if (res.ok) {
          raw.push(parsed);
          break;
        }
      } catch {
        status = 0;
      }
      const error =
        typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : status === 0
            ? "network_error"
            : "ingest_failed";
      const issues = Array.isArray((parsed as { issues?: unknown }).issues)
        ? ((parsed as { issues: unknown[] }).issues.filter((i) => typeof i === "string") as string[])
        : [];
      if (!isRetryable(status) || attempt >= maxAttempts) {
        if (issues.length) {
          console.error("[ingest] validation issues:", issues);
        }
        const message = issues[0] ? `${error}: ${issues[0]}` : error;
        throw new IngestHttpError(message, status, parsed);
      }
      await sleep(Math.min(30_000, 1_000 * 2 ** (attempt - 1)));
    }
    batches += 1;
    accepted += slice.length;
  }
  return { batches, accepted, raw };
}

/**
 * Snapshots record what the server already knows. Persist them only after every
 * batch was accepted; otherwise a failed upload would make the next scan think
 * those changes were already synced and they would never be sent.
 */
export async function syncScanResults<S>(
  results: { actions: IngestAction[]; nextSnapshot: S }[],
  ingest: (actions: IngestAction[]) => Promise<unknown>,
  saveSnapshot: (snapshot: S) => void,
): Promise<void> {
  const actions = results.flatMap((r) => r.actions);
  if (actions.length) await ingest(actions);
  for (const r of results) saveSnapshot(r.nextSnapshot);
}
