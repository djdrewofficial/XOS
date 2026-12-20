/* Resolve a 30-second audio preview for a title+artist pair.
   Uses Apple's free iTunes Search API first, then Deezer as a verified
   fallback for tracks missing from the US iTunes catalog (e.g. Bad Bunny).
   Never returns an unverified track — same strict title+artist rules as the
   Spotify matcher (karaoke/tribute/lullaby/cover/remix rejection).
   Multi-artist Vibo imports (e.g. "Juvenile, Lil Wayne & Manny Fresh") also
   accept a catalog hit credited only to the primary artist. YouTube channel
   suffixes (" - Topic", "VEVO") and "Artist - Song" manual import titles are
   cleaned before search/verify. */

import {
  normalizeMusicMatchText,
  pickStrictSpotifyMatch,
  scoreSpotifyCandidate,
  type SpotifyMatchCandidate,
} from "@/lib/planningMcpWrites";

export type PreviewFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export type ProviderIssue = {
  provider: "itunes" | "deezer";
  status: number | "timeout" | "network";
};

export type PreviewResolveResult = {
  url: string | null;
  source: "itunes" | "deezer" | null;
  matchedTitle?: string | null;
  matchedArtist?: string | null;
  providerIssues?: ProviderIssue[];
};

const PREVIEW_TIMEOUT_MS = 3500;

/** Split Vibo-style multi-artist strings on common separators. */
const MULTI_ARTIST_SPLIT_RE =
  /\s*(?:,|&|\/|\bx\b|\band\b|\bwith\b|\bfeaturing\b|\bfeat\.?|\bft\.?)\s+/i;

/** Known junk parentheticals from YouTube / dirty edits — safe to strip. */
const TITLE_JUNK_PAREN_RE =
  /\(\s*(?:official(?:\s+music)?\s+video|official\s+audio|lyrics?(?:\s+video)?|music\s+video|audio|hd|4k|super\s+clean\s+edit|dirty\s+version|explicit\s+video)\s*\)|\[\s*(?:official(?:\s+music)?\s+video|official\s+audio|lyrics?(?:\s+video)?|music\s+video|audio|hd|4k|super\s+clean\s+edit|dirty\s+version)\s*\]/gi;

/** Edition / version dash suffixes — not "Artist - Song" embeddings. */
const EMBEDDED_EDITION_SUFFIX_RE =
  /^(?:clean(?:\s+version)?|radio\s+edit|edited|no\s+curse|explicit|single\s+version|album\s+version|acoustic(?:\s+version)?|remaster(?:ed)?(?:\s+\d{2,4})?|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|remix|live(?:\s+version)?|instrumental(?:\s+version)?|sped\s+up|slowed(?:\s+down)?|from\b.+)$/i;

type ItunesSong = {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  previewUrl?: string;
};

type DeezerTrack = {
  id?: number;
  title?: string;
  title_short?: string;
  preview?: string;
  artist?: { name?: string };
  album?: { title?: string };
};

type FetchJsonResult<T> = {
  data: T | null;
  issue?: Omit<ProviderIssue, "provider">;
};

function cleanSearchTerm(s: string): string {
  return s
    .replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/#[\w.-]+/g, " ")
    .replace(/[()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Remove unmatched parentheses/brackets left over from messy imports. */
export function stripUnmatchedBrackets(input: string): string {
  const chars = [...input];
  const stack: number[] = [];
  const remove = new Set<number>();
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "(" || ch === "[") {
      stack.push(i);
    } else if (ch === ")" || ch === "]") {
      if (!stack.length) {
        remove.add(i);
        continue;
      }
      const openIdx = stack[stack.length - 1];
      const open = chars[openIdx];
      if ((open === "(" && ch === ")") || (open === "[" && ch === "]")) {
        stack.pop();
      } else {
        remove.add(i);
      }
    }
  }
  for (const idx of stack) remove.add(idx);
  return chars.filter((_, i) => !remove.has(i)).join("");
}

/**
 * Strip YouTube/uploader noise from titles for search + verify:
 * known junk parentheticals, #hashtags, and stray unmatched brackets.
 * Keeps meaningful version cues like (Radio) / (ReMarqable Remix).
 */
export function cleanPreviewTitle(title: string | null | undefined): string {
  let s = (title ?? "").trim();
  if (!s) return "";
  s = s.replace(TITLE_JUNK_PAREN_RE, " ");
  s = s.replace(/#[\w.-]+/g, " ");
  s = stripUnmatchedBrackets(s);
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Clean YouTube channel suffixes from artist names before search/match.
 * "Desloc Piccalo - Topic" → "Desloc Piccalo", "TylaVEVO" → "Tyla".
 */
export function cleanPreviewArtist(artist: string | null | undefined): string {
  let s = (artist ?? "").trim();
  if (!s) return "";
  s = s.replace(/\s*-\s*Topic\s*$/i, "").trim();
  s = s.replace(/VEVO$/i, "").trim();
  return s;
}

/**
 * Split an artist field into individual names.
 * e.g. "Juvenile, Lil Wayne & Manny Fresh" → ["Juvenile", "Lil Wayne", "Manny Fresh"]
 */
export function splitArtistNames(artist: string | null | undefined): string[] {
  const raw = (artist ?? "").trim();
  if (!raw) return [];
  return raw
    .split(MULTI_ARTIST_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Primary (lead) artist from a possibly multi-artist string.
 * e.g. "Juvenile, Lil Wayne & Manny Fresh" → "Juvenile"
 */
export function extractPrimaryArtist(artist: string | null | undefined): string {
  const parts = splitArtistNames(artist);
  return parts[0] ?? (artist ?? "").trim();
}

/** Featured artists named in the title: "(ft. Rihanna)", "feat. Lil Wayne". */
export function extractFeaturedArtistsFromTitle(title: string | null | undefined): string[] {
  const raw = (title ?? "").trim();
  if (!raw) return [];
  const paren = raw.match(/\((?:feat\.?|ft\.?|featuring)\s+([^)]+)\)/i);
  const inline = !paren
    ? raw.match(/\b(?:feat\.?|ft\.?|featuring)\s+(.+?)(?:\s*[([|]|$)/i)
    : null;
  const blob = (paren?.[1] ?? inline?.[1] ?? "").trim();
  if (!blob) return [];
  return splitArtistNames(blob);
}

/**
 * When a manual YouTube import stuffed "Artist - Song" into the title and left
 * an uploader as the artist, extract the embedded pair. Returns null when the
 * dash looks like an edition suffix or there is no clear artist/song split.
 */
export function extractEmbeddedArtistTitle(
  title: string | null | undefined,
  // Callers pass the uploader/channel artist for context; the split itself is
  // title-only. Kept so retries can compare embedded vs cleaned uploader.
  _uploaderArtist?: string | null,
): { artist: string; title: string } | null {
  const raw = cleanPreviewTitle(title);
  if (!raw) return null;

  // Prefer spaced dashes; also allow tight "Artist-Song" (e.g. F.L.Y-Swag Surfin).
  const spaced = raw.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const tight = !spaced ? raw.match(/^(.+?)-([A-Za-z0-9].+)$/) : null;
  const parts = spaced ?? tight;
  if (!parts) return null;

  let left = parts[1].trim();
  let right = parts[2].trim();
  if (!left || !right) return null;

  // "Song - Radio Edit" is not an embedded artist.
  if (EMBEDDED_EDITION_SUFFIX_RE.test(right)) return null;

  left = cleanPreviewArtist(left);
  right = cleanPreviewTitle(right);
  // Song core must be non-empty after dropping a trailing feat./ft. credit.
  const songCore = right.replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, "").trim() || right;
  if (!left || left.length < 2 || !songCore) return null;

  return { artist: left, title: right };
}

/**
 * Light normalize for featured-artist presence checks.
 * Unlike normalizeMusicMatchText, this keeps "feat. …" tails — featured credits
 * often live in the track title on iTunes/Deezer.
 */
function looseMusicTokens(input: string): string[] {
  return input
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[&+]/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((t) => t !== "and" && t.length > 1);
}

/** True when every significant token of `name` appears in the haystack text. */
function nameAppearsIn(name: string, haystack: string): boolean {
  const tokens = looseMusicTokens(name);
  if (!tokens.length) return false;
  const hayTokens = new Set(looseMusicTokens(haystack));
  return tokens.every((t) => hayTokens.has(t));
}

/**
 * How many of the non-primary requested artists appear in the candidate's
 * artist credit or title (feat. lines often live in the title on iTunes/Deezer).
 */
function featuredArtistBonus(
  requestedArtists: string[],
  candidate: SpotifyMatchCandidate,
): number {
  if (requestedArtists.length <= 1) return 0;
  const haystack = [candidate.artist, ...(candidate.artists ?? []), candidate.title]
    .filter(Boolean)
    .join(" ");
  let hits = 0;
  for (const name of requestedArtists.slice(1)) {
    if (nameAppearsIn(name, haystack)) hits += 1;
  }
  return hits;
}

function uniqueArtists(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const n = name.trim();
    if (!n) continue;
    const key = normalizeMusicMatchText(n);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

async function fetchJson<T>(
  url: string,
  fetchFn: PreviewFetch,
  timeoutMs: number,
): Promise<FetchJsonResult<T>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return { data: null, issue: { status: res.status } };
    return { data: (await res.json()) as T };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "AbortError") return { data: null, issue: { status: "timeout" } };
    return { data: null, issue: { status: "network" } };
  } finally {
    clearTimeout(timer);
  }
}

function itunesToCandidates(results: ItunesSong[]): SpotifyMatchCandidate[] {
  return (results ?? [])
    .filter((r) => Boolean(r.previewUrl) && Boolean(r.trackName))
    .map((r) => ({
      providerId: String(r.trackId ?? r.previewUrl),
      title: r.trackName ?? "",
      artist: r.artistName ?? "",
      artists: r.artistName ? [r.artistName] : [],
      album: r.collectionName ?? null,
      previewUrl: r.previewUrl ?? null,
    }));
}

function deezerToCandidates(data: DeezerTrack[]): SpotifyMatchCandidate[] {
  return (data ?? [])
    .filter((t) => Boolean(t.preview) && Boolean(t.title || t.title_short))
    .map((t) => ({
      providerId: String(t.id ?? t.preview),
      title: t.title || t.title_short || "",
      artist: t.artist?.name ?? "",
      artists: t.artist?.name ? [t.artist.name] : [],
      album: t.album?.title ?? null,
      previewUrl: t.preview ?? null,
    }));
}

/**
 * When the request lists multiple artists (or the title has feat./ft. credits),
 * accept a candidate credited to ANY one of those artists under the same strict
 * title + non-cover/non-karaoke/non-remix rules. Featured names in the
 * candidate artist/title are a ranking bonus only.
 */
function pickMultiArtistAnyMatch(
  title: string,
  artist: string,
  candidates: SpotifyMatchCandidate[],
): { url: string; matchedTitle: string; matchedArtist: string } | null {
  const fromField = splitArtistNames(artist);
  const fromTitle = extractFeaturedArtistsFromTitle(title);
  const names = uniqueArtists([...fromField, ...fromTitle]);

  // Only apply when genuinely multi-artist OR title carries feat. credits.
  if (fromTitle.length === 0) {
    if (names.length < 2) return null;
    const primary = names[0] ?? "";
    if (
      primary &&
      normalizeMusicMatchText(primary) === normalizeMusicMatchText(artist)
    ) {
      return null;
    }
  } else if (names.length < 1) {
    return null;
  }

  let best: {
    candidate: SpotifyMatchCandidate;
    score: number;
  } | null = null;

  for (const name of names) {
    for (const candidate of candidates) {
      const scored = scoreSpotifyCandidate({ title, artist: name }, candidate);
      if (!scored.ok) continue;
      const bonus = featuredArtistBonus(names, candidate);
      // Small tiebreaker so multi-credit candidates outrank single-artist hits.
      const score = scored.score + bonus * 0.02;
      if (!best || score > best.score) {
        best = { candidate, score };
      }
    }
  }

  if (!best?.candidate.previewUrl) return null;
  return {
    url: best.candidate.previewUrl,
    matchedTitle: best.candidate.title,
    matchedArtist: best.candidate.artist,
  };
}

/**
 * Pick a verified preview URL from already-fetched candidates (unit-testable).
 * Candidates without previewUrl are ignored.
 */
export function pickVerifiedPreview(
  title: string,
  artist: string | null | undefined,
  candidates: SpotifyMatchCandidate[],
): { url: string; matchedTitle: string; matchedArtist: string } | null {
  const cleanedTitle = cleanPreviewTitle(title) || title.trim();
  const cleanedArtist = cleanPreviewArtist(artist);
  const withPreview = candidates.filter((c) => Boolean(c.previewUrl?.trim()));
  const match = pickStrictSpotifyMatch(
    { title: cleanedTitle, artist: cleanedArtist || artist },
    withPreview,
  );
  if (match.status === "matched" && match.candidate.previewUrl) {
    return {
      url: match.candidate.previewUrl,
      matchedTitle: match.candidate.title,
      matchedArtist: match.candidate.artist,
    };
  }

  const fullArtist = cleanedArtist || (artist ?? "").trim();
  if (!fullArtist && !extractFeaturedArtistsFromTitle(cleanedTitle).length) {
    return null;
  }
  return pickMultiArtistAnyMatch(cleanedTitle, fullArtist, withPreview);
}

function pushIssue(
  issues: ProviderIssue[],
  provider: ProviderIssue["provider"],
  issue: FetchJsonResult<unknown>["issue"],
): void {
  if (!issue) return;
  issues.push({ provider, status: issue.status });
}

/** Search iTunes once for a given artist term and verify against the requested artist. */
async function searchItunesOnce(
  title: string,
  searchArtist: string | null | undefined,
  verifyArtist: string | null | undefined,
  fetchFn: PreviewFetch,
  timeoutMs: number,
  issues: ProviderIssue[],
): Promise<PreviewResolveResult> {
  const term = `${cleanSearchTerm(searchArtist ?? "")} ${cleanSearchTerm(title)}`.trim();
  if (!term) return { url: null, source: null };

  const url = `https://itunes.apple.com/search?media=music&entity=song&limit=20&term=${encodeURIComponent(term)}`;
  const { data: json, issue } = await fetchJson<{ results?: ItunesSong[] }>(
    url,
    fetchFn,
    timeoutMs,
  );
  pushIssue(issues, "itunes", issue);
  if (!json?.results?.length) return { url: null, source: null };

  const picked = pickVerifiedPreview(title, verifyArtist, itunesToCandidates(json.results));
  if (!picked) return { url: null, source: null };
  return {
    url: picked.url,
    source: "itunes",
    matchedTitle: picked.matchedTitle,
    matchedArtist: picked.matchedArtist,
  };
}

/** Search Deezer once for a given artist term and verify against the requested artist. */
async function searchDeezerOnce(
  title: string,
  searchArtist: string | null | undefined,
  verifyArtist: string | null | undefined,
  fetchFn: PreviewFetch,
  timeoutMs: number,
  issues: ProviderIssue[],
): Promise<PreviewResolveResult> {
  const q = [searchArtist?.trim(), title.trim()].filter(Boolean).join(" ");
  if (!q) return { url: null, source: null };

  const url = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=10`;
  const { data: json, issue } = await fetchJson<{ data?: DeezerTrack[] }>(
    url,
    fetchFn,
    timeoutMs,
  );
  pushIssue(issues, "deezer", issue);
  if (!json?.data?.length) return { url: null, source: null };

  const picked = pickVerifiedPreview(title, verifyArtist, deezerToCandidates(json.data));
  if (!picked) return { url: null, source: null };
  return {
    url: picked.url,
    source: "deezer",
    matchedTitle: picked.matchedTitle,
    matchedArtist: picked.matchedArtist,
  };
}

/**
 * Search with the full artist string; if that yields no verified match and a
 * distinct primary artist exists, retry with `${primaryArtist} ${title}`.
 */
async function searchWithPrimaryRetry(
  title: string,
  artist: string | null | undefined,
  searchOnce: (
    title: string,
    searchArtist: string | null | undefined,
    verifyArtist: string | null | undefined,
    fetchFn: PreviewFetch,
    timeoutMs: number,
    issues: ProviderIssue[],
  ) => Promise<PreviewResolveResult>,
  fetchFn: PreviewFetch,
  timeoutMs: number,
  issues: ProviderIssue[],
): Promise<PreviewResolveResult> {
  const full = (artist ?? "").trim();
  const primary = extractPrimaryArtist(artist);

  const first = await searchOnce(title, full || null, artist, fetchFn, timeoutMs, issues);
  if (first.url) return first;

  if (primary && full && normalizeMusicMatchText(primary) !== normalizeMusicMatchText(full)) {
    const retry = await searchOnce(title, primary, artist, fetchFn, timeoutMs, issues);
    if (retry.url) return retry;
  }

  return { url: null, source: null };
}

/** Search iTunes (limit=20) and return verified preview or null. */
export async function searchItunesPreview(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch = fetch,
  timeoutMs = PREVIEW_TIMEOUT_MS,
  issues: ProviderIssue[] = [],
): Promise<PreviewResolveResult> {
  return searchWithPrimaryRetry(title, artist, searchItunesOnce, fetchFn, timeoutMs, issues);
}

/**
 * Search Deezer (limit=10) and return verified preview or null.
 * Tries cleaned artist+title first (with primary-artist retry), then a
 * title-only search still verified against the requested artist.
 */
export async function searchDeezerPreview(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch = fetch,
  timeoutMs = PREVIEW_TIMEOUT_MS,
  issues: ProviderIssue[] = [],
): Promise<PreviewResolveResult> {
  const withArtist = await searchWithPrimaryRetry(
    title,
    artist,
    searchDeezerOnce,
    fetchFn,
    timeoutMs,
    issues,
  );
  if (withArtist.url) return withArtist;

  // Title-only fallback — still enforces the same strict artist+title verify.
  if (title.trim()) {
    const titleOnly = await searchDeezerOnce(
      title,
      null,
      artist,
      fetchFn,
      timeoutMs,
      issues,
    );
    if (titleOnly.url) return titleOnly;
  }

  return { url: null, source: null };
}

async function resolveOnce(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch,
  timeoutMs: number,
  issues: ProviderIssue[],
): Promise<PreviewResolveResult> {
  const itunes = await searchItunesPreview(title, artist, fetchFn, timeoutMs, issues);
  if (itunes.url) return itunes;

  const deezer = await searchDeezerPreview(title, artist, fetchFn, timeoutMs, issues);
  if (deezer.url) return deezer;

  return { url: null, source: null };
}

/**
 * Resolve a preview URL: iTunes first, then Deezer (artist+title, then
 * title-only). Cleans YouTube artist suffixes and retries with embedded
 * "Artist - Song" title pairs when the uploader credit fails verification.
 * Returns `{ url: null }` when neither source has a strictly verified match.
 */
export async function resolveMusicPreviewUrl(
  title: string,
  artist: string | null | undefined,
  opts: { fetchFn?: PreviewFetch; timeoutMs?: number } = {},
): Promise<PreviewResolveResult> {
  const trimmedTitle = title.trim();
  if (!trimmedTitle) return { url: null, source: null };

  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? PREVIEW_TIMEOUT_MS;
  const issues: ProviderIssue[] = [];

  const cleanedTitle = cleanPreviewTitle(trimmedTitle) || trimmedTitle;
  const cleanedArtist = cleanPreviewArtist(artist);

  const first = await resolveOnce(
    cleanedTitle,
    cleanedArtist || artist,
    fetchFn,
    timeoutMs,
    issues,
  );
  if (first.url) {
    return { ...first, providerIssues: issues.length ? issues : undefined };
  }

  // Manual YouTube imports: title holds "Artist - Song", artist is an uploader.
  const embedded = extractEmbeddedArtistTitle(trimmedTitle, cleanedArtist || artist);
  if (embedded) {
    const sameArtist =
      normalizeMusicMatchText(embedded.artist) ===
      normalizeMusicMatchText(cleanedArtist || artist || "");
    const sameTitle =
      normalizeMusicMatchText(embedded.title) ===
      normalizeMusicMatchText(cleanedTitle);
    if (!sameArtist || !sameTitle) {
      const retry = await resolveOnce(
        embedded.title,
        embedded.artist,
        fetchFn,
        timeoutMs,
        issues,
      );
      if (retry.url) {
        return { ...retry, providerIssues: issues.length ? issues : undefined };
      }
    }
  }

  return {
    url: null,
    source: null,
    providerIssues: issues.length ? issues : undefined,
  };
}
