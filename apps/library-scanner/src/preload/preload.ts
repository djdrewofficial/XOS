import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

export type ScanProgress = {
  phase: "walk" | "tags" | "history" | "diff" | "done";
  filesSeen: number;
  filesTagged: number;
  currentFile?: string;
  message?: string;
};

const api = {
  getConfig: () => ipcRenderer.invoke("config:get"),
  setBaseUrl: (baseUrl: string) => ipcRenderer.invoke("config:setBaseUrl", baseUrl),
  getPairStatus: () => ipcRenderer.invoke("pair:status"),
  pair: (code: string) => ipcRenderer.invoke("pair:submit", code),
  unpair: () => ipcRenderer.invoke("pair:clear"),
  listFolders: () => ipcRenderer.invoke("folders:list") as Promise<string[]>,
  pickFolders: () => ipcRenderer.invoke("folders:pick") as Promise<string[]>,
  removeFolder: (folder: string) =>
    ipcRenderer.invoke("folders:remove", folder) as Promise<string[]>,
  startScan: () => ipcRenderer.invoke("scan:start"),
  getLastSync: () => ipcRenderer.invoke("sync:last"),
  exportFromPrep: (opts: {
    prepRunId: string;
    format: "serato_crate" | "m3u8";
    name: string;
  }) => ipcRenderer.invoke("export:fromPrep", opts),
  writeExportPayload: (payload: unknown) =>
    ipcRenderer.invoke("export:writePayload", payload),
  onScanProgress: (cb: (progress: ScanProgress) => void) => {
    const listener = (_event: IpcRendererEvent, progress: ScanProgress) => cb(progress);
    ipcRenderer.on("scan:progress", listener);
    return () => ipcRenderer.removeListener("scan:progress", listener);
  },
};

contextBridge.exposeInMainWorld("xosScanner", api);

export type XosScannerApi = typeof api;
