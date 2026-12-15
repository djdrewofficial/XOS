/**
 * Capture event page v2 review screenshots from the local fixture preview.
 * Requires: EVENT_PAGE_V2_PREVIEW=1 and `npm run dev` on :3000.
 *
 * Usage: node scripts/event-page-v2-review/capture.mjs
 */
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3000";
const OUT = process.env.SCREENSHOT_DIR || "/opt/cursor/artifacts";
mkdirSync(OUT, { recursive: true });

const EVENTS = [
  { key: "villa", slug: "villa", label: "venue-billed Villa Toscana" },
  { key: "wedding", slug: "wedding", label: "client-paid wedding" },
  { key: "past", slug: "past", label: "past event with balance owed" },
];

const TABS = ["overview", "client", "money", "crew", "planning", "messages", "files", "activity"];

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, deviceScaleFactor: 1 },
  { name: "phone", width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
];

async function shot(page, name, opts = {}) {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path, fullPage: !!opts.fullPage, animations: "disabled" });
  console.log("wrote", path);
  return path;
}

async function waitReady(page) {
  await page.waitForSelector("[data-preview-shell]", { timeout: 60_000 });
  await page.waitForTimeout(400);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const consoleErrors = [];

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: !!vp.isMobile,
      hasTouch: !!vp.hasTouch,
    });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`${vp.name}: ${msg.text()}`);
    });
    page.on("pageerror", (err) => consoleErrors.push(`${vp.name} pageerror: ${err.message}`));

    for (const ev of EVENTS) {
      // Header / overview first (viewport crop + full page)
      await page.goto(`${BASE}/dev/event-v2-preview/${ev.key}?tab=overview`, { waitUntil: "networkidle" });
      await waitReady(page);
      await shot(page, `${vp.name}_${ev.slug}_overview_top`);
      await shot(page, `${vp.name}_${ev.slug}_overview`, { fullPage: true });

      for (const tab of TABS) {
        if (tab === "overview") continue;
        await page.goto(`${BASE}/dev/event-v2-preview/${ev.key}?tab=${tab}`, { waitUntil: "networkidle" });
        await waitReady(page);
        await shot(page, `${vp.name}_${ev.slug}_${tab}`, { fullPage: true });
      }
    }

    // Classic comparison for wedding only
    await page.goto(`${BASE}/dev/event-v2-preview/wedding?classic=1`, { waitUntil: "networkidle" });
    await waitReady(page);
    await shot(page, `${vp.name}_wedding_classic_top`);
    await shot(page, `${vp.name}_wedding_classic`, { fullPage: true });

    await context.close();
  }

  await browser.close();

  if (consoleErrors.length) {
    console.log("\n--- console errors ---");
    for (const e of consoleErrors.slice(0, 40)) console.log(e);
    if (consoleErrors.length > 40) console.log(`… +${consoleErrors.length - 40} more`);
  } else {
    console.log("\nNo console errors captured.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
