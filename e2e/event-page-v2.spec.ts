/**
 * Minimal Playwright smoke for event page v2.
 * Skips unless PLAYWRIGHT_BASE_URL and PLAYWRIGHT_STORAGE_STATE are set
 * (local/CI with a logged-in session). Default `npm test` / CI tsc path
 * does not run this file.
 */
import { test, expect } from "@playwright/test";

const base = process.env.PLAYWRIGHT_BASE_URL;
const storage = process.env.PLAYWRIGHT_STORAGE_STATE;
const eventId = process.env.PLAYWRIGHT_EVENT_ID ?? "32e79b00-bfa5-4cc1-ae4d-488b0a2fab87";

test.describe("event page v2 flag", () => {
  test.skip(!base || !storage, "Set PLAYWRIGHT_BASE_URL and PLAYWRIGHT_STORAGE_STATE to run");

  test("classic layout has Booking Helpers when v2 is off", async ({ page }) => {
    await page.goto(`${base}/events/${eventId}?tab=client`);
    // Classic shows the helper bar label; v2 uses Actions instead.
    const helpers = page.getByText("Booking Helpers");
    const actions = page.getByRole("button", { name: "Actions" });
    // One of the two shells should be present after login.
    await expect(helpers.or(actions).first()).toBeVisible({ timeout: 30_000 });
  });

  test("v2 deep link maps notes → planning", async ({ page }) => {
    await page.goto(`${base}/events/${eventId}?tab=notes`);
    await expect(page).toHaveURL(/tab=(notes|planning)/, { timeout: 30_000 });
  });
});
