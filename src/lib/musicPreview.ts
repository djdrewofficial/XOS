/* Resolve a 30-second audio preview for a title+artist pair.
   Uses Apple's free iTunes Search API first, then Deezer as a verified
   fallback for tracks missing from the US iTunes catalog (e.g. Bad Bunny).
   Never returns an unverified track — same strict title+artist rules as the
   Spotify matcher (karaoke/tribute/lullaby/cover/remix rejection).
   Multi-artist Vibo imports (e.g. "Juvenile, Lil Wayne & Manny Fresh") also
   accept a catalog hit credited only to the primary artist. */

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

export type PreviewResolveResult = {
  url: string | null;
  source: "itunes" | "deezer" | null;
  matchedTitle?: string | null;
  matchedArtist?: string | null;
};

const PREVIEW_TIMEOUT_MS = 3500;

/** Split Vibo-style multi-artist strings on common separators. */
const MULTI_ARTIST_SPLIT_RE =
  /\s*(?:,|&|\/|\bx\b|\bwith\b|\bfeaturing\b|\bfeat\.?|\bft\.?)\s+/i;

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

function cleanSearchTerm(s: string): string {
  return s.replace(/\s*[([].*?[)\]]\s*/g, " ").replace(/\s+/g, " ").trim();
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

async function fetchJson<T>(
  url: string,
  fetchFn: PreviewFetch,
  timeoutMs: number,
): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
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
 * When the full multi-artist string fails strict coverage (catalog credits only
 * the lead artist), accept candidates that match the primary artist under the
 * same title + non-cover/non-karaoke/non-remix rules. Featured names in the
 * candidate artist/title are a ranking bonus only.
 */
function pickMultiArtistPrimaryMatch(
  title: string,
  artist: string,
  candidates: SpotifyMatchCandidate[],
): { url: string; matchedTitle: string; matchedArtist: string } | null {
  const names = splitArtistNames(artist);
  const primary = names[0] ?? "";
  if (!primary || names.length < 2) return null;
  // Only apply when the field is genuinely multi-artist (primary ≠ full string).
  if (normalizeMusicMatchText(primary) === normalizeMusicMatchText(artist)) return null;

  let best: {
    candidate: SpotifyMatchCandidate;
    score: number;
  } | null = null;

  for (const candidate of candidates) {
    const scored = scoreSpotifyCandidate({ title, artist: primary }, candidate);
    if (!scored.ok) continue;
    const bonus = featuredArtistBonus(names, candidate);
    // Small tiebreaker so "Juvenile feat. Lil Wayne" outranks plain "Juvenile".
    const score = scored.score + bonus * 0.02;
    if (!best || score > best.score) {
      best = { candidate, score };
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
  const withPreview = candidates.filter((c) => Boolean(c.previewUrl?.trim()));
  const match = pickStrictSpotifyMatch({ title, artist }, withPreview);
  if (match.status === "matched" && match.candidate.previewUrl) {
    return {
      url: match.candidate.previewUrl,
      matchedTitle: match.candidate.title,
      matchedArtist: match.candidate.artist,
    };
  }

  const fullArtist = (artist ?? "").trim();
  if (!fullArtist) return null;
  return pickMultiArtistPrimaryMatch(title, fullArtist, withPreview);
}

/** Search iTunes once for a given artist term and verify against the requested artist. */
async function searchItunesOnce(
  title: string,
  searchArtist: string | null | undefined,
  verifyArtist: string | null | undefined,
  fetchFn: PreviewFetch,
  timeoutMs: number,
): Promise<PreviewResolveResult> {
  const term = `${cleanSearchTerm(searchArtist ?? "")} ${cleanSearchTerm(title)}`.trim();
  if (!term) return { url: null, source: null };

  const url = `https://itunes.apple.com/search?media=music&entity=song&limit=20&term=${encodeURIComponent(term)}`;
  const json = await fetchJson<{ results?: ItunesSong[] }>(url, fetchFn, timeoutMs);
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
): Promise<PreviewResolveResult> {
  const q = [searchArtist?.trim(), title.trim()].filter(Boolean).join(" ");
  if (!q) return { url: null, source: null };

  const url = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=10`;
  const json = await fetchJson<{ data?: DeezerTrack[] }>(url, fetchFn, timeoutMs);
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
  ) => Promise<PreviewResolveResult>,
  fetchFn: PreviewFetch,
  timeoutMs: number,
): Promise<PreviewResolveResult> {
  const full = (artist ?? "").trim();
  const primary = extractPrimaryArtist(artist);

  const first = await searchOnce(title, full || null, artist, fetchFn, timeoutMs);
  if (first.url) return first;

  if (primary && full && normalizeMusicMatchText(primary) !== normalizeMusicMatchText(full)) {
    const retry = await searchOnce(title, primary, artist, fetchFn, timeoutMs);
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
): Promise<PreviewResolveResult> {
  return searchWithPrimaryRetry(title, artist, searchItunesOnce, fetchFn, timeoutMs);
}

/** Search Deezer (limit=10) and return verified preview or null. */
export async function searchDeezerPreview(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch = fetch,
  timeoutMs = PREVIEW_TIMEOUT_MS,
): Promise<PreviewResolveResult> {
  return searchWithPrimaryRetry(title, artist, searchDeezerOnce, fetchFn, timeoutMs);
}

/**
 * Resolve a preview URL: iTunes first, then one Deezer fallback.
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

  const itunes = await searchItunesPreview(trimmedTitle, artist, fetchFn, timeoutMs);
  if (itunes.url) return itunes;

  const deezer = await searchDeezerPreview(trimmedTitle, artist, fetchFn, timeoutMs);
  if (deezer.url) return deezer;

  return { url: null, source: null };
}
