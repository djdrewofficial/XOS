/* Independent controls for HighLevel conversation sync vs notifications /
   Camila / automated customer replies. Defaults are fail-safe: notifications
   and automation OFF. Sync itself is also OFF until explicitly enabled so a
   deploy cannot silently re-attach outbound side effects. */

export const GHL_SYNC_CONTROL_DEFAULTS = {
  /** Authenticated webhook + cron may pull conversations / consent / unread. */
  conversationSyncEnabled: false,
  /** Staff bell / inbound_message notifications from the webhook. */
  staffNotificationsEnabled: false,
  /** Future Camila lead agent — must stay false until deliberately launched. */
  camilaEnabled: false,
  /** Automated customer SMS/email replies from inbound events. */
  automatedCustomerResponsesEnabled: false,
} as const;

export type GhlSyncControls = {
  conversationSyncEnabled: boolean;
  staffNotificationsEnabled: boolean;
  camilaEnabled: boolean;
  automatedCustomerResponsesEnabled: boolean;
};

/** Map a company_settings-shaped row (or null) to controls. Missing → all OFF. */
export function resolveGhlSyncControls(
  row: Partial<{
    ghl_conversation_sync_enabled: boolean | null;
    ghl_staff_notifications_enabled: boolean | null;
    ghl_camila_enabled: boolean | null;
    ghl_automated_customer_responses_enabled: boolean | null;
  }> | null | undefined,
): GhlSyncControls {
  return {
    conversationSyncEnabled: row?.ghl_conversation_sync_enabled === true,
    staffNotificationsEnabled: row?.ghl_staff_notifications_enabled === true,
    camilaEnabled: row?.ghl_camila_enabled === true,
    automatedCustomerResponsesEnabled: row?.ghl_automated_customer_responses_enabled === true,
  };
}

/** True only when staff notifications may run (requires sync path + explicit flag). */
export function staffNotificationsAllowed(controls: GhlSyncControls): boolean {
  return controls.conversationSyncEnabled && controls.staffNotificationsEnabled;
}

/** Camila must never run unless both the global flag and sync are on. */
export function camilaAllowed(controls: GhlSyncControls): boolean {
  return controls.conversationSyncEnabled && controls.camilaEnabled;
}

export function automatedResponsesAllowed(controls: GhlSyncControls): boolean {
  return controls.conversationSyncEnabled && controls.automatedCustomerResponsesEnabled;
}
