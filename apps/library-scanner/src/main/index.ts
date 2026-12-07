/**
 * XOS Library Scanner — Electron main (macOS only).
 * Indexes local audio tags + DJ play history; syncs metadata to XOS.
 * Never uploads audio files.
 */

import { app, BrowserWindow, shell } from "electron";
import { join } from "node:path";
import { registerIpcHandlers } from "./ipc";
import { isSafeExternalUrl } from "../../shared/syncClient";

const isMac = process.platform === "darwin";

function createWindow(): void {
  const win = new BrowserWindow({
    width: 880,
    height: 720,
    minWidth: 720,
    minHeight: 560,
    title: "XOS Library Scanner",
    backgroundColor: "#1a1428",
    webPreferences: {
      preload: join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // keytar / native needs non-sandbox preload bridge only; main holds secrets
    },
  });

  win.loadFile(join(__dirname, "../renderer/index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });
}

app.whenReady().then(() => {
  if (!isMac && process.env.XOS_SCANNER_ALLOW_NON_MAC !== "1") {
    console.error("XOS Library Scanner supports macOS only.");
    // Still allow boot in CI/dev Linux for tests of compiled JS; UI warns.
  }
  registerIpcHandlers();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
