/* Future Camila lead-agent eligibility (PURE — no Camila calls, no sends).
   Feature flag ghl_camila_enabled defaults OFF. This module only returns a
   structured decision with reasons for a future orchestrator to consume. */

import { camilaAllowed, type GhlSyncControls } from "@/lib/ghlSyncControls";
import { classifySmsKeyword } from "@/lib/smsKeywordClassify";

export const CAMILA_TIMEZONE = "America/New_York";

export type CamilaEligibilityInput = {
  controls: GhlSyncControls;
  /** XOS / GHL SMS DND or STOP suppression. */
  smsSuppressed: boolean;
  /** Ambiguous consent hold. */
  smsHoldForReview: boolean;
  /** Explicit marketing opt-in on file (separate from START). */
  marketingConsentGranted: boolean;
  /** Client already has a booked-group event. */
  hasBookedEvent: boolean;
  /** Upcoming consultation / appointment on calendar. */
  hasScheduledConsultation: boolean;
  /** Staff marked conversation for human handling. */
  humanHandoff: boolean;
  /** Known existing client with active (non-archived) event work. */
  existingClientWithActiveEvent: boolean;
  /** Same provider message already processed. */
  duplicateMessage: boolean;
  /** Client asked not to receive AI / auto outreach. */
  communicationPrefBlocksAi: boolean;
  /** Preferred language when known. */
  languagePreference: "en" | "es" | "unknown";
  /** Wall-clock instant to evaluate quiet hours (UTC Date or ms). */
  now?: Date | number;
  /** Quiet hours local to America/New_York (inclusive start, exclusive end). */
  quietHours?: { startHour: number; endHour: number };
  /** Latest inbound body (duplicate / consent classification context). */
  inboundBody?: string | null;
};

export type CamilaEligibilityDecision = {
  eligible: boolean;
  /** Master kill switch — always false until controls.camilaEnabled is on. */
  featureEnabled: boolean;
  reasons: string[];
  languagePreference: "en" | "es" | "unknown";
  inQuietHours: boolean;
};

function hourInTimeZone(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  // Some engines emit "24" for midnight.
  return hour === 24 ? 0 : hour;
}

/** Quiet hours default 21:00–08:00 America/New_York. */
export function isInQuietHours(
  now: Date,
  quiet: { startHour: number; endHour: number } = { startHour: 21, endHour: 8 },
  timeZone: string = CAMILA_TIMEZONE,
): boolean {
  const hour = hourInTimeZone(now, timeZone);
  if (quiet.startHour === quiet.endHour) return false;
  if (quiet.startHour < quiet.endHour) {
    return hour >= quiet.startHour && hour < quiet.endHour;
  }
  // Wraps midnight (e.g. 21 → 8)
  return hour >= quiet.startHour || hour < quiet.endHour;
}

/**
 * Decide whether Camila *may* engage. Never sends. Never calls Camila.
 * Defaults to ineligible whenever the feature flag is off or any blocker hits.
 */
export function evaluateCamilaEligibility(input: CamilaEligibilityInput): CamilaEligibilityDecision {
  const reasons: string[] = [];
  const featureEnabled = camilaAllowed(input.controls);
  if (!featureEnabled) reasons.push("camila_feature_disabled");

  if (input.smsSuppressed) reasons.push("sms_suppressed_or_dnd");
  if (input.smsHoldForReview) reasons.push("sms_hold_for_review");
  if (!input.marketingConsentGranted) reasons.push("no_marketing_consent");
  if (input.hasBookedEvent) reasons.push("client_booked");
  if (input.hasScheduledConsultation) reasons.push("scheduled_consultation");
  if (input.humanHandoff) reasons.push("human_handoff");
  if (input.existingClientWithActiveEvent) reasons.push("existing_client_active_event");
  if (input.duplicateMessage) reasons.push("duplicate_message");
  if (input.communicationPrefBlocksAi) reasons.push("communication_preference_blocks_ai");

  const inboundClass = classifySmsKeyword(input.inboundBody);
  if (inboundClass === "stop" || inboundClass === "hold") {
    reasons.push(`inbound_consent_${inboundClass}`);
  }

  const now = input.now instanceof Date ? input.now : new Date(input.now ?? Date.now());
  const quiet = input.quietHours ?? { startHour: 21, endHour: 8 };
  const inQuietHours = isInQuietHours(now, quiet);
  if (inQuietHours) reasons.push("quiet_hours");

  const uniqueReasons = [...new Set(reasons)];
  // Feature off → never eligible. Feature on → eligible only with zero blockers.
  const eligible = featureEnabled && uniqueReasons.length === 0;

  return {
    eligible,
    featureEnabled,
    reasons: uniqueReasons,
    languagePreference: input.languagePreference,
    inQuietHours,
  };
}
