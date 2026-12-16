/** Legacy /vibo/<token> → /start/<token>. Token is re-encoded for the path segment. */

import { permanentRedirect } from "next/navigation";

/** HTTP status used by Next.js permanentRedirect. */
export const VIBO_REDIRECT_STATUS = 308 as const;

export function startPathForViboToken(token: string): string {
  return `/start/${encodeURIComponent(token)}`;
}

/** Perform the permanent redirect (throws NEXT_REDIRECT like Next.js). */
export function redirectViboTokenToStart(token: string): never {
  permanentRedirect(startPathForViboToken(token));
}
