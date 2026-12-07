/** HTTP helpers for XOS library endpoints. */

import { createHash, randomUUID } from "node:crypto";
import type { IngestAction, IngestRequest } from "../../shared/ingest";
import { APP_VERSION, INGEST_BATCH_SIZE, getHostname } from "./config";
import { getDeviceToken } from "./keychain";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getDeviceToken();
  if (!token) throw new ApiError("not_paired", 401);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

export async function pairDevice(
  baseUrl: string,
  code: string,
): Promise<{ deviceId: string; token: string; tokenPrefix: string; label: string }> {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/library/pair`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      code: code.trim(),
      hostname: getHostname(),
      appVersion: APP_VERSION,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(String(body.error ?? "pair_failed"), res.status, body);
  }
  if (typeof body.token !== "string" || typeof body.deviceId !== "string") {
    throw new ApiError("invalid_pair_response", 500, body);
  }
  return {
    deviceId: body.deviceId,
    token: body.token,
    tokenPrefix: String(body.tokenPrefix ?? ""),
    label: String(body.label ?? "Mac"),
  };
}

function batchIdempotencyKey(actions: IngestAction[]): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(actions));
  return `ingest-${hash.digest("hex").slice(0, 24)}-${randomUUID().slice(0, 8)}`;
}

export type IngestBatchResult = {
  batches: number;
  accepted: number;
  raw: unknown[];
};

export async function ingestActions(
  baseUrl: string,
  actions: IngestAction[],
  opts?: { snapshotWatermark?: string },
): Promise<IngestBatchResult> {
  if (!actions.length) return { batches: 0, accepted: 0, raw: [] };
  const headers = await authHeaders();
  const root = baseUrl.replace(/\/+$/, "");
  const raw: unknown[] = [];
  let accepted = 0;
  let batches = 0;

  for (let i = 0; i < actions.length; i += INGEST_BATCH_SIZE) {
    const slice = actions.slice(i, i + INGEST_BATCH_SIZE);
    const payload: IngestRequest = {
      idempotencyKey: batchIdempotencyKey(slice),
      appVersion: APP_VERSION,
      hostname: getHostname(),
      snapshotWatermark: opts?.snapshotWatermark,
      actions: slice,
    };
    const res = await fetch(`${root}/api/library/ingest`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        typeof (body as { error?: string }).error === "string"
          ? (body as { error: string }).error
          : "ingest_failed",
        res.status,
        body,
      );
    }
    batches += 1;
    accepted += slice.length;
    raw.push(body);
  }

  return { batches, accepted, raw };
}

export type ExportSelection = {
  relativePath: string;
  driveId?: string;
  volumeIdentityHash?: string;
  isInternal?: boolean;
  title?: string | null;
  artist?: string | null;
  durationMs?: number | null;
  mustPlay?: boolean;
};

export type ExportPayload = {
  exportId?: string;
  format: "serato_crate" | "m3u8";
  name: string;
  selections: ExportSelection[];
};

export async function fetchExport(
  baseUrl: string,
  opts: { prepRunId: string; format: "serato_crate" | "m3u8"; name: string },
): Promise<ExportPayload> {
  const headers = await authHeaders();
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/library/export`, {
    method: "POST",
    headers,
    body: JSON.stringify(opts),
  });
  const body = (await res.json().catch(() => ({}))) as ExportPayload & { error?: string };
  if (!res.ok) {
    throw new ApiError(body.error ?? "export_failed", res.status, body);
  }
  if (!Array.isArray(body.selections)) {
    throw new ApiError("invalid_export_response", 500, body);
  }
  return {
    exportId: body.exportId,
    format: body.format,
    name: body.name,
    selections: body.selections,
  };
}
