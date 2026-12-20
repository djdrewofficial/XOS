/* Resolve a 30-second audio preview for a title+artist pair.
   Uses Apple's free iTunes Search API first, then Deezer as a verified
   fallback for tracks missing from the US iTunes catalog (e.g. Bad Bunny).
   Never returns an unverified track — same strict title+artist rules as the
   Spotify matcher (karaoke/tribute/lullaby/cover/remix rejection). */

import {
  pickStrictSpotifyMatch,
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
  if (match.status !== "matched" || !match.candidate.previewUrl) return null;
  return {
    url: match.candidate.previewUrl,
    matchedTitle: match.candidate.title,
    matchedArtist: match.candidate.artist,
  };
}

/** Search iTunes (limit=20) and return verified preview or null. */
export async function searchItunesPreview(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch = fetch,
  timeoutMs = PREVIEW_TIMEOUT_MS,
): Promise<PreviewResolveResult> {
  const term = `${cleanSearchTerm(artist ?? "")} ${cleanSearchTerm(title)}`.trim();
  if (!term) return { url: null, source: null };

  const url = `https://itunes.apple.com/search?media=music&entity=song&limit=20&term=${encodeURIComponent(term)}`;
  const json = await fetchJson<{ results?: ItunesSong[] }>(url, fetchFn, timeoutMs);
  if (!json?.results?.length) return { url: null, source: null };

  const picked = pickVerifiedPreview(title, artist, itunesToCandidates(json.results));
  if (!picked) return { url: null, source: null };
  return {
    url: picked.url,
    source: "itunes",
    matchedTitle: picked.matchedTitle,
    matchedArtist: picked.matchedArtist,
  };
}

/** Search Deezer (limit=10) and return verified preview or null. */
export async function searchDeezerPreview(
  title: string,
  artist: string | null | undefined,
  fetchFn: PreviewFetch = fetch,
  timeoutMs = PREVIEW_TIMEOUT_MS,
): Promise<PreviewResolveResult> {
  const q = [artist?.trim(), title.trim()].filter(Boolean).join(" ");
  if (!q) return { url: null, source: null };

  const url = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=10`;
  const json = await fetchJson<{ data?: DeezerTrack[] }>(url, fetchFn, timeoutMs);
  if (!json?.data?.length) return { url: null, source: null };

  const picked = pickVerifiedPreview(title, artist, deezerToCandidates(json.data));
  if (!picked) return { url: null, source: null };
  return {
    url: picked.url,
    source: "deezer",
    matchedTitle: picked.matchedTitle,
    matchedArtist: picked.matchedArtist,
  };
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
