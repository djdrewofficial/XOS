/**
 * Two-step "review, then confirm" gate for client-facing sends.
 *
 * The confirm button sits where the review button was, so a double click (or
 * Enter pressed twice) would otherwise review and send in one gesture. A
 * confirm that lands within CONFIRM_ARM_MS of arming is ignored, and a body
 * edited after review re-arms instead of sending text the user never saw.
 */
export const CONFIRM_ARM_MS = 600;

export type ConfirmState = {
  awaiting: boolean;
  armedAt: number;
  reviewedBody: string;
};

export type ConfirmStep = "arm" | "ignore" | "send";

export function confirmStep(state: ConfirmState, body: string, now: number): ConfirmStep {
  if (!state.awaiting) return "arm";
  if (body !== state.reviewedBody) return "arm";
  if (now - state.armedAt < CONFIRM_ARM_MS) return "ignore";
  return "send";
}
