/**
 * Device bearer token storage.
 * Prefers macOS Keychain via keytar; falls back to a mode-0600 file under
 * userData when keytar is unavailable (CI / missing native module).
 */

import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYTAR_ACCOUNT, KEYTAR_SERVICE } from "./config";

type Keytar = {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
};

let keytarMod: Keytar | null | undefined;

function loadKeytar(): Keytar | null {
  if (keytarMod !== undefined) return keytarMod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    keytarMod = require("keytar") as Keytar;
  } catch (err) {
    console.warn(
      "[keychain] keytar unavailable; using file fallback",
      err instanceof Error ? err.message : err,
    );
    keytarMod = null;
  }
  return keytarMod;
}

function fallbackPath(): string {
  const dir = join(app.getPath("userData"), "secrets");
  mkdirSync(dir, { recursive: true });
  return join(dir, "device-token");
}

export async function getDeviceToken(): Promise<string | null> {
  const kt = loadKeytar();
  if (kt) {
    try {
      return await kt.getPassword(KEYTAR_SERVICE, KEYTAR_ACCOUNT);
    } catch (err) {
      console.warn("[keychain] get failed", err instanceof Error ? err.message : err);
    }
  }
  try {
    const p = fallbackPath();
    if (!existsSync(p)) return null;
    return readFileSync(p, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export async function setDeviceToken(token: string): Promise<void> {
  const kt = loadKeytar();
  if (kt) {
    await kt.setPassword(KEYTAR_SERVICE, KEYTAR_ACCOUNT, token);
    return;
  }
  const p = fallbackPath();
  writeFileSync(p, token, { encoding: "utf8", mode: 0o600 });
}

export async function clearDeviceToken(): Promise<void> {
  const kt = loadKeytar();
  if (kt) {
    try {
      await kt.deletePassword(KEYTAR_SERVICE, KEYTAR_ACCOUNT);
    } catch {
      /* ignore */
    }
  }
  try {
    const p = fallbackPath();
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* ignore */
  }
}
