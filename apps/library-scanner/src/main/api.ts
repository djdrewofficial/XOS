/** HTTP helpers for XOS library endpoints. */

import { randomUUID } from "node:crypto";
import type { IngestAction } from "../../shared/ingest";
import { IngestHttpError, ingestBatches, normalizeBaseUrl } from "../../shared/syncClient";
import { APP_VERSION, INGEST_BATCH_SIZE } from "./config";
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
  const url = `${normalizeBaseUrl(baseUrl)}/api/library/pair`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      code: code.trim(),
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
  const token = await getDeviceToken();
  if (!token) throw new ApiError("not_paired", 401);
  try {
    return await ingestBatches({
      baseUrl,
      token,
      actions,
      scanId: randomUUID(),
      appVersion: APP_VERSION,
      batchSize: INGEST_BATCH_SIZE,
      snapshotWatermark: opts?.snapshotWatermark,
    });
  } catch (err) {
    if (err instanceof IngestHttpError) {
      const body = err.body as { issues?: unknown } | undefined;
      const issues = Array.isArray(body?.issues)
        ? body.issues.filter((i): i is string => typeof i === "string")
        : [];
      if (issues.length) console.error("[ingest] sync validation issues:", issues);
      const message =
        issues[0] && !err.message.includes(issues[0]) ? `${err.message}: ${issues[0]}` : err.message;
      throw new ApiError(message, err.status, err.body);
    }
    throw err;
  }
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
  const res = await fetch(`${normalizeBaseUrl(baseUrl)}/api/library/export`, {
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
