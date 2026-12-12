import { defineConfig, devices } from "@playwright/test";

/**
 * Optional e2e config. Not part of default CI (`npm test` + tsc).
 * Run with: npx playwright test
 * Requires PLAYWRIGHT_BASE_URL and usually PLAYWRIGHT_STORAGE_STATE.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL,
    storageState: process.env.PLAYWRIGHT_STORAGE_STATE || undefined,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
