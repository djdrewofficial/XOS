import { safeHref } from "@/lib/mergeHref";

/** Absolute http(s) URL safe for window.location / Location headers after
    sign / offer / planning. Relative paths and javascript:/data: are rejected. */
export function safeAbsoluteHttpUrl(raw: string | null | undefined): string | null {
  const escaped = safeHref(String(raw ?? ""));
  if (!escaped) return null;
  // safeHref attribute-escapes; reverse the ones it adds for a Location value.
  const url = escaped
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  if (!/^https?:\/\//i.test(url)) return null;
  return url;
}

/** Same-origin relative path for staff next= redirects (leading slash, no //). */
export function safeRelativePath(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  if (!t.startsWith("/") || t.startsWith("//")) return null;
  if (/[\0\r\n\\]/.test(t)) return null;
  try {
    const u = new URL(t, "https://xos.local");
    if (u.origin !== "https://xos.local") return null;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}
