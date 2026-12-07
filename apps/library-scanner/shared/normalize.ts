/** Song title/artist normalization for matching. */

const FEAT_RE = /\s*[(\[{]?\s*(?:feat\.?|ft\.?|featuring)\s+.+?[)\]}]?\s*$/i;
const VERSION_TOKEN_RE =
  /\b(clean|explicit|dirty|radio\s*edit|radio|extended|instrumental|acoustic|live|remaster(?:ed)?|remix|edit|mix|version|vip|bootleg|mono|stereo)\b/gi;

const PUNCT_RE = /[^\p{L}\p{N}\s]+/gu;
const MULTI_SPACE = /\s+/g;

/** Strip combining marks (accents). */
export function stripAccents(input: string): string {
  return input.normalize("NFD").replace(/\p{M}+/gu, "");
}

export type NormalizedSong = {
  title: string;
  artist: string;
  versionTags: string[];
  rawTitle: string;
  rawArtist: string;
};

function collectVersionTags(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(VERSION_TOKEN_RE)) {
    const t = match[1].toLowerCase().replace(/\s+/g, " ").trim();
    if (t === "dirty") tags.add("explicit");
    else if (t === "remastered") tags.add("remaster");
    else if (t === "radio edit") tags.add("radio");
    else tags.add(t);
  }
  return [...tags].sort();
}

function coreText(input: string): string {
  let s = stripAccents(input).toLowerCase();
  s = s.replace(FEAT_RE, " ");
  s = s.replace(VERSION_TOKEN_RE, " ");
  s = s.replace(PUNCT_RE, " ");
  s = s.replace(MULTI_SPACE, " ").trim();
  return s;
}

export function normalizeSong(title: string, artist = ""): NormalizedSong {
  const rawTitle = title ?? "";
  const rawArtist = artist ?? "";
  const versionTags = [
    ...new Set([
      ...collectVersionTags(rawTitle),
      ...collectVersionTags(rawArtist),
    ]),
  ].sort();
  return {
    title: coreText(rawTitle),
    artist: coreText(rawArtist.replace(FEAT_RE, " ")),
    versionTags,
    rawTitle,
    rawArtist,
  };
}

export function isCleanVersion(tags: string[]): boolean {
  return tags.includes("clean") && !tags.includes("explicit");
}

export function isExplicitVersion(tags: string[]): boolean {
  return tags.includes("explicit");
}

/** Dice coefficient on bigrams — cheap, good for short titles. */
export function stringSimilarity(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bigrams = (s: string) => {
    const map = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      map.set(bg, (map.get(bg) ?? 0) + 1);
    }
    return map;
  };
  const A = bigrams(a);
  const B = bigrams(b);
  let overlap = 0;
  for (const [bg, count] of A) {
    const other = B.get(bg);
    if (other) overlap += Math.min(count, other);
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}
