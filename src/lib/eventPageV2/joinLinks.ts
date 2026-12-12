/**
 * Event page v2 never prints a join link in full: it shows the host and the
 * last few characters so staff can tell links apart, and Copy puts the full
 * URL on the clipboard.
 */
export function maskJoinLink(url: string, tail = 4): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  const end = trimmed.length > tail ? trimmed.slice(-tail) : "";
  try {
    const { host } = new URL(trimmed);
    return end ? `${host}/…${end}` : `${host}/…`;
  } catch {
    return end ? `…${end}` : "…";
  }
}
