#!/usr/bin/env node
/** Copy non-TS renderer assets into dist after tsc. */
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRenderer = join(root, "src", "renderer");
const distRenderer = join(root, "dist", "src", "renderer");

mkdirSync(distRenderer, { recursive: true });
for (const name of ["index.html", "styles.css"]) {
  const from = join(srcRenderer, name);
  if (!existsSync(from)) {
    console.warn(`[copy-static] missing ${name}`);
    continue;
  }
  cpSync(from, join(distRenderer, name));
}
console.log("[copy-static] renderer assets copied →", distRenderer);
