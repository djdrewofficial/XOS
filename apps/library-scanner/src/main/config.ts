import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeBaseUrl } from "../../shared/syncClient";

export const APP_VERSION = "0.1.0";
export const DEFAULT_XOS_BASE_URL = "https://xos.xpressdjs.com";
export const KEYTAR_SERVICE = "com.xpressdjs.library-scanner";
export const KEYTAR_ACCOUNT = "device-token";
export const TAG_READ_TIMEOUT_MS = 2_000;
export const INGEST_BATCH_SIZE = 1_000;
export const SNAPSHOT_FILENAME = ".xos-library-snapshot.json";

export type PersistedConfig = {
  baseUrl: string;
  folders: string[];
  deviceId: string | null;
  tokenPrefix: string | null;
  deviceLabel: string | null;
  lastSync: LastSyncSummary | null;
};

export type LastSyncSummary = {
  at: string;
  upserts: number;
  removals: number;
  foldersScanned: number;
  filesSeen: number;
  durationMs: number;
  error?: string;
};

function configPath(): string {
  return join(app.getPath("userData"), "scanner-config.json");
}

function safeBaseUrl(value: unknown, fallback: string): string {
  try {
    return normalizeBaseUrl(String(value || fallback));
  } catch {
    return DEFAULT_XOS_BASE_URL;
  }
}

export function loadConfig(): PersistedConfig {
  const fallback: PersistedConfig = {
    baseUrl: safeBaseUrl(process.env.XOS_BASE_URL?.trim(), DEFAULT_XOS_BASE_URL),
    folders: [],
    deviceId: null,
    tokenPrefix: null,
    deviceLabel: null,
    lastSync: null,
  };
  try {
    const p = configPath();
    if (!existsSync(p)) return fallback;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<PersistedConfig>;
    return {
      baseUrl: safeBaseUrl(raw.baseUrl, fallback.baseUrl),
      folders: Array.isArray(raw.folders) ? raw.folders.filter((f) => typeof f === "string") : [],
      deviceId: raw.deviceId ?? null,
      tokenPrefix: raw.tokenPrefix ?? null,
      deviceLabel: raw.deviceLabel ?? null,
      lastSync: raw.lastSync ?? null,
    };
  } catch {
    return fallback;
  }
}

export function saveConfig(cfg: PersistedConfig): void {
  const dir = app.getPath("userData");
  mkdirSync(dir, { recursive: true });
  writeFileSync(configPath(), JSON.stringify(cfg, null, 2), "utf8");
}

export function snapshotsDir(): string {
  const dir = join(app.getPath("userData"), "drive-snapshots");
  mkdirSync(dir, { recursive: true });
  return dir;
}
