import { BrowserWindow, dialog, ipcMain } from "electron";
import type { ExportPayload } from "./api";
import { ApiError, fetchExport, ingestActions, pairDevice } from "./api";
import {
  type LastSyncSummary,
  type PersistedConfig,
  loadConfig,
  saveConfig,
} from "./config";
import { writeExportPayload } from "./exportWrite";
import { clearDeviceToken, getDeviceToken, setDeviceToken } from "./keychain";
import { type ScanProgress, scanFolders } from "./scan";
import { saveSnapshot } from "./snapshotStore";
import { normalizeBaseUrl, syncScanResults } from "../../shared/syncClient";

let scanning = false;

function sendProgress(progress: ScanProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("scan:progress", progress);
  }
}

export type PairStatus = {
  paired: boolean;
  deviceId: string | null;
  tokenPrefix: string | null;
  deviceLabel: string | null;
  baseUrl: string;
  hasToken: boolean;
};

export function registerIpcHandlers(): void {
  ipcMain.handle("config:get", async (): Promise<PersistedConfig & { paired: boolean }> => {
    const cfg = loadConfig();
    const token = await getDeviceToken();
    return { ...cfg, paired: Boolean(token && cfg.deviceId) };
  });

  ipcMain.handle("config:setBaseUrl", async (_e, baseUrl: string) => {
    const cfg = loadConfig();
    cfg.baseUrl = normalizeBaseUrl(String(baseUrl ?? ""));
    saveConfig(cfg);
    return cfg.baseUrl;
  });

  ipcMain.handle("pair:status", async (): Promise<PairStatus> => {
    const cfg = loadConfig();
    const token = await getDeviceToken();
    return {
      paired: Boolean(token && cfg.deviceId),
      deviceId: cfg.deviceId,
      tokenPrefix: cfg.tokenPrefix,
      deviceLabel: cfg.deviceLabel,
      baseUrl: cfg.baseUrl,
      hasToken: Boolean(token),
    };
  });

  ipcMain.handle("pair:submit", async (_e, code: string) => {
    const cfg = loadConfig();
    const result = await pairDevice(cfg.baseUrl, String(code ?? ""));
    await setDeviceToken(result.token);
    cfg.deviceId = result.deviceId;
    cfg.tokenPrefix = result.tokenPrefix;
    cfg.deviceLabel = result.label;
    saveConfig(cfg);
    return {
      paired: true,
      deviceId: result.deviceId,
      tokenPrefix: result.tokenPrefix,
      deviceLabel: result.label,
      baseUrl: cfg.baseUrl,
      hasToken: true,
    } satisfies PairStatus;
  });

  ipcMain.handle("pair:clear", async () => {
    await clearDeviceToken();
    const cfg = loadConfig();
    cfg.deviceId = null;
    cfg.tokenPrefix = null;
    cfg.deviceLabel = null;
    saveConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("folders:list", async () => loadConfig().folders);

  ipcMain.handle("folders:pick", async () => {
    const win = BrowserWindow.getFocusedWindow();
    const result = win
      ? await dialog.showOpenDialog(win, {
          properties: ["openDirectory", "multiSelections"],
          title: "Choose music folders to scan",
        })
      : await dialog.showOpenDialog({
          properties: ["openDirectory", "multiSelections"],
          title: "Choose music folders to scan",
        });
    if (result.canceled || !result.filePaths.length) return loadConfig().folders;
    const cfg = loadConfig();
    const set = new Set(cfg.folders);
    for (const p of result.filePaths) set.add(p);
    cfg.folders = [...set];
    saveConfig(cfg);
    return cfg.folders;
  });

  ipcMain.handle("folders:remove", async (_e, folder: string) => {
    const cfg = loadConfig();
    cfg.folders = cfg.folders.filter((f) => f !== folder);
    saveConfig(cfg);
    return cfg.folders;
  });

  ipcMain.handle("scan:start", async () => {
    if (scanning) throw new Error("scan_in_progress");
    const cfg = loadConfig();
    if (!cfg.folders.length) throw new Error("no_folders");
    const token = await getDeviceToken();
    if (!token || !cfg.deviceId) throw new Error("not_paired");

    scanning = true;
    const started = Date.now();
    try {
      const results = await scanFolders(cfg.folders, sendProgress);
      const upserts = results.reduce((n, r) => n + r.upserts, 0);
      const removals = results.reduce((n, r) => n + r.removals, 0);
      const filesSeen = results.reduce((n, r) => n + r.filesSeen, 0);

      const snapshotWatermark = new Date().toISOString();
      await syncScanResults(
        results,
        (actions) => ingestActions(cfg.baseUrl, actions, { snapshotWatermark }),
        saveSnapshot,
      );

      const summary: LastSyncSummary = {
        at: new Date().toISOString(),
        upserts,
        removals,
        foldersScanned: cfg.folders.length,
        filesSeen,
        durationMs: Date.now() - started,
      };
      cfg.lastSync = summary;
      saveConfig(cfg);
      sendProgress({
        phase: "done",
        filesSeen,
        filesTagged: upserts,
        message: `Synced ${upserts} updates, ${removals} removals`,
      });
      return summary;
    } catch (err) {
      let message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "scan_failed";
      if (err instanceof ApiError) {
        const body = err.body as { issues?: unknown } | undefined;
        const issues = Array.isArray(body?.issues)
          ? body.issues.filter((i): i is string => typeof i === "string")
          : [];
        if (issues.length) {
          console.error("[sync] server validation issues:", issues);
          if (!message.includes(issues[0]!)) message = `${message}: ${issues[0]}`;
        }
      }
      const summary: LastSyncSummary = {
        at: new Date().toISOString(),
        upserts: 0,
        removals: 0,
        foldersScanned: cfg.folders.length,
        filesSeen: 0,
        durationMs: Date.now() - started,
        error: message,
      };
      cfg.lastSync = summary;
      saveConfig(cfg);
      throw err;
    } finally {
      scanning = false;
    }
  });

  ipcMain.handle("sync:last", async () => loadConfig().lastSync);

  ipcMain.handle(
    "export:fromPrep",
    async (
      _e,
      opts: { prepRunId: string; format: "serato_crate" | "m3u8"; name: string },
    ) => {
      const cfg = loadConfig();
      const payload = await fetchExport(cfg.baseUrl, opts);
      return writeExportPayload(payload, { preferredFolders: cfg.folders });
    },
  );

  ipcMain.handle("export:writePayload", async (_e, payload: ExportPayload) => {
    const cfg = loadConfig();
    return writeExportPayload(payload, { preferredFolders: cfg.folders });
  });
}
