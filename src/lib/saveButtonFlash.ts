/** Whether SaveButton should flash "✓ Saved" after a submit finishes.
 *  - success omitted → legacy (any completed submit)
 *  - success true → flash
 *  - success false → do not flash (failed Result-returning actions) */
export function shouldFlashSaved(success: boolean | undefined): boolean {
  return success !== false;
}

/** How long the Saved flash stays visible (must match SaveButton). */
export const SAVE_BUTTON_FLASH_MS = 2200;
