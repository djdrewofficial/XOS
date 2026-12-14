/**
 * Client-facing label for packages (and add-ons): prefer `client_facing_name`
 * when set and non-empty; otherwise the internal `name`.
 * Matches render_merge_tags SQL: coalesce(nullif(client_facing_name, ''), name)
 * and the existing `client_facing_name || name` pattern in document/account code.
 */
export function resolveClientFacingName(
  name: string,
  clientFacingName: string | null | undefined,
): string {
  return clientFacingName || name;
}
