"use client";

import type { ReactNode } from "react";

export const RUN_HELPER_EVENT = "xos:run-helper";

/**
 * Event page v2: helpers live inside the Actions menu (not rendered until it
 * opens), so a #helper-<id> anchor has nothing to scroll to. This asks the
 * visible BookingHelperBar to open that helper's normal confirm dialog.
 */
export default function RunHelperLink({
  helperId,
  className,
  children,
}: {
  helperId: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => window.dispatchEvent(new CustomEvent(RUN_HELPER_EVENT, { detail: helperId }))}
    >
      {children}
    </button>
  );
}
