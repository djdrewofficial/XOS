/** Simple UTF-8 m3u8 playlist writer (secondary export format). */

export function encodeM3u8(entries: { path: string; title?: string; durationSec?: number }[]): string {
  const lines = ["#EXTM3U"];
  for (const e of entries) {
    const dur = e.durationSec != null && e.durationSec >= 0 ? Math.round(e.durationSec) : -1;
    const title = (e.title ?? e.path).replace(/[\r\n]/g, " ");
    lines.push(`#EXTINF:${dur},${title}`);
    lines.push(e.path.replace(/\\/g, "/"));
  }
  return lines.join("\n") + "\n";
}

export function parseM3u8(text: string): { path: string; title?: string; durationSec?: number }[] {
  const lines = text.split(/\r?\n/);
  const out: { path: string; title?: string; durationSec?: number }[] = [];
  let pending: { title?: string; durationSec?: number } | null = null;
  for (const line of lines) {
    if (!line || line.startsWith("#EXTM3U")) continue;
    if (line.startsWith("#EXTINF:")) {
      const m = /^#EXTINF:(-?\d+),(.*)$/.exec(line);
      pending = m
        ? { durationSec: Number(m[1]), title: m[2] }
        : {};
      continue;
    }
    if (line.startsWith("#")) continue;
    out.push({ path: line, ...(pending ?? {}) });
    pending = null;
  }
  return out;
}
