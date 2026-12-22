/** Batch planner writes for MCP (Vibo → Xpress App Group B migration).
    Uses the existing planning_* tables only — no schema changes.
    Pure helpers are unit-tested; DB helpers take a minimal admin client. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePlanningNote } from "@/lib/planningNotes";

export const PHOTOBOOTH_LIBRARY_MODULE = "photobooth";

/** Strip accidental HTML tags from Vibo/export notes without decoding entities.
    Preserves `\n` paragraph breaks (normalizes `\r\n` → `\n`). */
export function stripAccidentalHtml(input: string): string {
  return input
    .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Normalize an answer into the plain-text shape planning_question_answers stores. */
export function normalizePlannerAnswer(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const parts = value.map((v) => String(v).trim()).filter(Boolean);
    return parts.length ? parts.join("|") : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }
  return null;
}

export function answerIsNonEmpty(answer: string | null | undefined): boolean {
  return Boolean(answer && answer.trim());
}

export type SaveAnswerItem = { question_id: string; answer: unknown };

export type SaveAnswersResult = {
  saved: number;
  skipped: number;
  errors: { question_id: string; error: string }[];
  results: { question_id: string; status: "saved" | "skipped" | "error"; error?: string }[];
};

export function planAnswerWrites(
  items: SaveAnswerItem[],
  existingByQuestionId: Map<string, string | null>,
  knownQuestionIds: Set<string>,
  overwrite: boolean,
): {
  toUpsert: { question_id: string; answer: string }[];
  skipped: string[];
  errors: { question_id: string; error: string }[];
} {
  const toUpsert: { question_id: string; answer: string }[] = [];
  const skipped: string[] = [];
  const errors: { question_id: string; error: string }[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const questionId = String(item.question_id ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(questionId)) {
      errors.push({ question_id: questionId || "(missing)", error: "question_id must be a uuid." });
      continue;
    }
    if (seen.has(questionId)) {
      errors.push({ question_id: questionId, error: "Duplicate question_id in this batch." });
      continue;
    }
    seen.add(questionId);

    if (!knownQuestionIds.has(questionId)) {
      errors.push({ question_id: questionId, error: "That question is not on this event." });
      continue;
    }

    const normalized = normalizePlannerAnswer(item.answer);
    if (normalized == null) {
      errors.push({ question_id: questionId, error: "Answer is empty after normalization." });
      continue;
    }

    const existing = existingByQuestionId.get(questionId);
    if (!overwrite && answerIsNonEmpty(existing)) {
      skipped.push(questionId);
      continue;
    }
    toUpsert.push({ question_id: questionId, answer: normalized });
  }

  return { toUpsert, skipped, errors };
}

export type AddSongItem = {
  title: string;
  artist?: string | null;
  cover_art_url?: string | null;
  artwork_url?: string | null;
  notes?: string | null;
  comment?: string | null;
  note?: string | null;
  spotify_id?: string | null;
  spotify_uri?: string | null;
  provider?: "spotify" | "apple" | "youtube" | "manual" | null;
  provider_id?: string | null;
  preview_url?: string | null;
  external_url?: string | null;
  album?: string | null;
  duration_ms?: number | null;
  isrc?: string | null;
  is_must_play?: boolean;
  is_do_not_play?: boolean;
  must_play?: boolean;
  do_not_play?: boolean;
};

export function songKey(title: string, artist: string | null | undefined): string {
  return `${title.trim().toLowerCase()}::${(artist ?? "").trim().toLowerCase()}`;
}

export function extractSpotifyId(input: {
  spotify_id?: string | null;
  spotify_uri?: string | null;
  provider_id?: string | null;
}): string | null {
  const raw = (input.spotify_id || input.provider_id || input.spotify_uri || "").trim();
  if (!raw) return null;
  const uri = raw.match(/spotify:track:([A-Za-z0-9]+)/i);
  if (uri) return uri[1];
  const url = raw.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/i);
  if (url) return url[1];
  if (/^[A-Za-z0-9]{10,}$/.test(raw)) return raw;
  return null;
}

export type PlannedSongRow = {
  title: string;
  artist: string | null;
  note: string | null;
  artwork_url: string | null;
  preview_url: string | null;
  external_url: string | null;
  album: string | null;
  duration_ms: number | null;
  isrc: string | null;
  provider: "spotify" | "apple" | "youtube" | "manual";
  provider_id: string | null;
  must_play: boolean;
  do_not_play: boolean;
  sort_order: number;
  matched_spotify: boolean;
  match_status: "matched" | "manual_fallback" | "provided_spotify" | "not_requested";
  match_reason: string | null;
  matched_spotify_title: string | null;
  matched_spotify_artist: string | null;
};

export function planSongWrites(
  songs: AddSongItem[],
  existingKeys: Set<string>,
  startSortOrder: number,
): {
  toInsert: PlannedSongRow[];
  skipped: { title: string; artist: string | null; reason: string }[];
  errors: { index: number; title?: string; error: string }[];
} {
  const toInsert: PlannedSongRow[] = [];
  const skipped: { title: string; artist: string | null; reason: string }[] = [];
  const errors: { index: number; title?: string; error: string }[] = [];
  const batchKeys = new Set<string>();
  let nextOrder = startSortOrder;

  songs.forEach((raw, index) => {
    const title = String(raw.title ?? "").trim();
    if (!title) {
      errors.push({ index, error: "Song title is required." });
      return;
    }
    const artist = raw.artist == null ? null : String(raw.artist).trim() || null;
    const key = songKey(title, artist);
    if (existingKeys.has(key) || batchKeys.has(key)) {
      skipped.push({ title, artist, reason: "Duplicate title+artist already in this section." });
      return;
    }
    batchKeys.add(key);

    const spotifyId = extractSpotifyId(raw);
    const providerRaw = raw.provider;
    const provider: PlannedSongRow["provider"] =
      providerRaw === "spotify" || providerRaw === "apple" || providerRaw === "youtube" || providerRaw === "manual"
        ? providerRaw
        : spotifyId
          ? "spotify"
          : "manual";

    const noteRaw = raw.note ?? raw.notes ?? raw.comment ?? null;
    const note = noteRaw == null ? null : String(noteRaw).trim() || null;
    const artwork = (raw.cover_art_url ?? raw.artwork_url ?? null);
    const artworkUrl = artwork == null ? null : String(artwork).trim() || null;
    const providedSpotify = provider === "spotify" && Boolean(spotifyId);

    toInsert.push({
      title,
      artist,
      note,
      artwork_url: artworkUrl,
      preview_url: raw.preview_url == null ? null : String(raw.preview_url).trim() || null,
      external_url: raw.external_url == null ? null : String(raw.external_url).trim() || null,
      album: raw.album == null ? null : String(raw.album).trim() || null,
      duration_ms: typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) ? raw.duration_ms : null,
      isrc: raw.isrc == null ? null : String(raw.isrc).trim() || null,
      provider,
      provider_id: spotifyId ?? (raw.provider_id == null ? null : String(raw.provider_id).trim() || null),
      must_play: raw.is_must_play === true || raw.must_play === true,
      do_not_play: raw.is_do_not_play === true || raw.do_not_play === true,
      sort_order: nextOrder++,
      matched_spotify: false,
      match_status: providedSpotify ? "provided_spotify" : "not_requested",
      match_reason: providedSpotify ? "Caller supplied Spotify id." : null,
      matched_spotify_title: null,
      matched_spotify_artist: null,
    });
  });

  return { toInsert, skipped, errors };
}

// ───────────────────────── Strict Spotify matcher ─────────────────────────

const YOUTUBE_NOISE_RE =
  /\s*[|\-–—]\s*lyrics\b|\(\s*official\s+(?:music\s+)?(?:video|audio)\s*\)|\[\s*official\s+(?:music\s+)?(?:video|audio)\s*\]|\(\s*official\s+audio\s*\)|\(\s*lyrics?\s*\)|\[\s*lyrics?\s*\]|\[\s*hd\s*\]|\(\s*hd\s*\)|\(\s*official\s*\)|\[\s*official\s*\]|\blyric\s+video\b|\bmusic\s+video\b/gi;

const VERSION_KEEP_RE =
  /\b(clean(?:\s+version)?|radio\s+edit|edited|no\s+curse|acoustic|remix|live|instrumental|sped\s+up|slowed(?:\s+down)?)\b/gi;

/** Known edition / version suffixes that may follow a dash after the real title. */
const EDITION_DASH_SUFFIX_RE =
  /^(?:clean(?:\s+version)?|radio\s+edit|edited|no\s+curse|explicit|single\s+version|album\s+version|acoustic(?:\s+version)?|remaster(?:ed)?(?:\s+\d{2,4})?|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|remix|live(?:\s+version)?|instrumental(?:\s+version)?|sped\s+up|slowed(?:\s+down)?|from\b.+|feat\.?.+|ft\.?.+|featuring\b.+)$/i;

const CLEAN_REQUEST_RE = /\b(clean(?:\s+version)?|radio\s+edit|edited|no\s+curse)\b/i;

const COVERISH_REQUEST_RE =
  /\b(karaoke|instrumental|cover|piano|string|acoustic|lullaby|tribute|backing\s+track)\b/i;

/** Remix / alt-mix tags on candidates — rejected unless the couple asked for them. */
const REMIXISH_CANDIDATE_RE =
  /\b(remix|club\s+mix|extended\s+mix|vip\s+mix|sped\s+up|slowed(?:\s+down)?|nightcore|8[\s-]?d(?:\s+audio)?)\b/i;

const REMIXISH_REQUEST_RE =
  /\b(remix|mix|sped\s+up|slowed(?:\s+down)?|nightcore|8[\s-]?d(?:\s+audio)?)\b/i;

const KARAOKE_INDICATORS = [
  "karaoke",
  "in the style of",
  "originally performed by",
  "made famous by",
  "tribute to",
  "backing track",
  "piano cover",
  "lullaby",
  "ringtone",
  "8-bit",
  "8 bit",
  "music box",
  "prosound",
  "party tyme",
  "ameritz",
  "hit crew",
  "sings the hits",
  "vitamin string quartet",
] as const;

/** Version/noise tokens ignored for core title similarity (kept for preference flags). */
const TITLE_NOISE_TOKENS = new Set([
  "clean", "radio", "edit", "edited", "version", "acoustic", "remix", "live",
  "instrumental", "sped", "up", "slowed", "down", "official", "audio", "video",
  "lyrics", "lyric", "hd", "4k", "music", "curse", "no",
]);

const TITLE_MIN_SCORE = 0.72;
const ARTIST_MIN_SCORE = 0.55;
const TITLE_COVERAGE_MIN = 0.8;

export type SpotifyMatchCandidate = {
  providerId: string;
  title: string;
  artist: string;
  artists?: string[];
  album?: string | null;
  artworkUrl?: string | null;
  previewUrl?: string | null;
  externalUrl?: string | null;
  durationMs?: number | null;
  isrc?: string | null;
  explicit?: boolean | null;
};

export type SpotifyMatchOk = {
  status: "matched";
  candidate: SpotifyMatchCandidate;
  score: number;
  reason: string;
};

export type SpotifyMatchMiss = {
  status: "manual_fallback";
  reason: string;
};

export type SpotifyMatchResult = SpotifyMatchOk | SpotifyMatchMiss;

/** Lowercase, strip diacritics, normalize &/and/+, drop punctuation / feat. suffixes. */
export function normalizeMusicMatchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b'`]/g, "")
    .replace(/[\u201c\u201d\u201e\u201f"]/g, "")
    .replace(/[&+]/g, " and ")
    .replace(/\b(feat\.?|ft\.?|featuring)\b.*$/i, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeMusicMatch(input: string): string[] {
  return normalizeMusicMatchText(input).split(" ").filter((t) => t.length > 0);
}

export function coreTitleTokens(input: string): string[] {
  return tokenizeMusicMatch(input).filter((t) => !TITLE_NOISE_TOKENS.has(t) && t.length > 1);
}

/**
 * Strip YouTube/Vibo noise from a title while keeping meaningful version cues.
 * When the title looks like `Artist - Actual Title` (left side matches the
 * artist, or the right side is not a known edition tag), keep the actual title
 * — never strip an arbitrary dash suffix down to just the artist name.
 */
export function cleanMusicSearchTitle(title: string, artist?: string | null): string {
  let out = title.replace(YOUTUBE_NOISE_RE, " ");
  // Drop hashtag challenge spam ("#FlexLinedancechallenge").
  out = out.replace(/#[\w.-]+/g, " ");
  // Drop leftover " | Something" tails that aren't version cues (YouTube).
  out = out.replace(/\s*[|]\s*(?!.*\b(clean|radio|edit|acoustic|remix|live|instrumental|sped|slowed)\b).+$/i, "");

  const dashParts = out.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  if (dashParts) {
    const left = dashParts[1].trim();
    const right = dashParts[2].trim();
    const leftNorm = normalizeMusicMatchText(left);
    const artistNorm = artist?.trim() ? normalizeMusicMatchText(artist) : "";
    const rightIsEdition = EDITION_DASH_SUFFIX_RE.test(right);
    const leftTokens = tokenizeMusicMatch(left).filter((t) => t.length > 1);
    const artistTokens = artist?.trim()
      ? tokenizeMusicMatch(artist).filter((t) => t.length > 1)
      : [];
    const artistTokenHit =
      leftTokens.length > 0 &&
      artistTokens.length > 0 &&
      leftTokens.filter((t) => artistTokens.includes(t)).length / leftTokens.length >= 0.8;
    const leftMatchesArtist =
      Boolean(artistNorm) &&
      (leftNorm === artistNorm ||
        artistNorm.includes(leftNorm) ||
        leftNorm.includes(artistNorm) ||
        artistTokenHit);

    if (leftMatchesArtist && right) {
      // "Cupid - FLEX dance song..." → keep "FLEX dance song..."
      out = right;
    } else if (rightIsEdition) {
      // "Song - Remastered / Radio Edit / From ..." → keep the song title.
      out = left;
    }
    // Otherwise keep the full "Left - Right" string (do not strip arbitrarily).
  }

  out = out.replace(/\s+/g, " ").trim();
  // Re-assert kept version phrases still present if they were in the original.
  const kept = [...title.matchAll(new RegExp(VERSION_KEEP_RE.source, "gi"))].map((m) => m[0]);
  for (const phrase of kept) {
    if (!new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "i").test(out)) {
      out = `${out} ${phrase}`.trim();
    }
  }
  return out.replace(/\s+/g, " ").trim() || title.trim();
}

export function buildSpotifySearchQuery(title: string, artist?: string | null): string {
  const cleanedTitle = cleanMusicSearchTitle(title, artist);
  const cleanedArtist = artist?.trim() ? artist.trim() : "";
  return [cleanedTitle, cleanedArtist].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

export function wantsCleanVersion(title: string, artist?: string | null): boolean {
  return CLEAN_REQUEST_RE.test(`${title} ${artist ?? ""}`);
}

export function wantsCoverishVersion(title: string, artist?: string | null): boolean {
  return COVERISH_REQUEST_RE.test(`${title} ${artist ?? ""}`);
}

export function wantsRemixVersion(title: string, artist?: string | null): boolean {
  return REMIXISH_REQUEST_RE.test(`${title} ${artist ?? ""}`);
}

export function isRemixishCandidate(candidate: SpotifyMatchCandidate, allowRemix: boolean): boolean {
  if (allowRemix) return false;
  const blob = `${candidate.title} ${candidate.album ?? ""}`;
  return REMIXISH_CANDIDATE_RE.test(blob);
}

/** True when artwork is missing or not on Spotify's CDN (e.g. dead Vibo hosts). */
export function needsSpotifyArtworkRefresh(artworkUrl: string | null | undefined): boolean {
  if (!artworkUrl || !artworkUrl.trim()) return true;
  try {
    const host = new URL(artworkUrl).hostname.toLowerCase();
    return host !== "i.scdn.co" && !host.endsWith(".scdn.co");
  } catch {
    return true;
  }
}

/** Prefer Spotify artwork whenever a verified match supplies one. */
export function resolveMatchedArtworkUrl(
  existingUrl: string | null | undefined,
  spotifyArtworkUrl: string | null | undefined,
): string | null {
  if (spotifyArtworkUrl?.trim()) return spotifyArtworkUrl.trim();
  return existingUrl?.trim() || null;
}

export function isKaraokeishText(text: string): boolean {
  const n = text.toLowerCase();
  return KARAOKE_INDICATORS.some((ind) => n.includes(ind));
}

export function isKaraokeishCandidate(candidate: SpotifyMatchCandidate, allowCoverish: boolean): boolean {
  if (allowCoverish) return false;
  const blob = [
    candidate.title,
    candidate.album ?? "",
    candidate.artist,
    ...(candidate.artists ?? []),
  ].join(" ");
  return isKaraokeishText(blob);
}

function tokenOverlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let inter = 0;
  for (const t of a) if (setB.has(t)) inter += 1;
  const union = new Set([...a, ...b]).size;
  return union ? inter / union : 0;
}

function tokenCoverage(query: string[], candidate: string[]): number {
  if (!query.length) return 1;
  const setC = new Set(candidate);
  let hit = 0;
  for (const t of query) if (setC.has(t)) hit += 1;
  return hit / query.length;
}

/** Cheap normalized Levenshtein ratio for short titles (e.g. DtMF). */
export function stringSimilarity(a: string, b: string): number {
  const s = normalizeMusicMatchText(a);
  const t = normalizeMusicMatchText(b);
  if (!s && !t) return 1;
  if (!s || !t) return 0;
  if (s === t) return 1;
  const m = s.length;
  const n = t.length;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[m][n] / Math.max(m, n);
}

function titleScore(queryTitle: string, candidateTitle: string): { score: number; ok: boolean; reason?: string } {
  const qCore = coreTitleTokens(queryTitle);
  const cCore = coreTitleTokens(candidateTitle);
  const qNorm = normalizeMusicMatchText(cleanMusicSearchTitle(queryTitle));
  const cNorm = normalizeMusicMatchText(candidateTitle);

  if (!qCore.length && !qNorm) return { score: 0, ok: false, reason: "Empty title." };

  // Very short titles (DtMF, etc.): demand near-exact normalized equality.
  if (qNorm.length > 0 && qNorm.length <= 5) {
    const sim = stringSimilarity(qNorm, cNorm);
    if (sim < 0.9 && cNorm !== qNorm && !cNorm.split(" ").includes(qNorm)) {
      return { score: sim, ok: false, reason: `Short title "${qNorm}" did not match "${cNorm}".` };
    }
    return { score: Math.max(sim, 0.95), ok: true };
  }

  const overlap = tokenOverlap(qCore, cCore);
  const coverage = tokenCoverage(qCore, cCore);
  const sim = stringSimilarity(qCore.join(" "), cCore.join(" "));
  const score = Math.max(overlap, sim * 0.95);

  if (coverage < TITLE_COVERAGE_MIN) {
    return { score, ok: false, reason: `Title coverage too low (${coverage.toFixed(2)}).` };
  }
  if (score < TITLE_MIN_SCORE) {
    return { score, ok: false, reason: `Title similarity too low (${score.toFixed(2)}).` };
  }
  return { score, ok: true };
}

function artistScore(
  queryArtist: string | null | undefined,
  candidate: SpotifyMatchCandidate,
  opts: { allowCoverish?: boolean } = {},
): { score: number; ok: boolean; reason?: string } {
  const raw = (queryArtist ?? "").trim();
  if (!raw) return { score: 1, ok: true };

  // Karaoke/tribute catalogs rarely credit the original artist once the caller asked for that style.
  if (opts.allowCoverish && isKaraokeishText([candidate.title, candidate.album ?? "", candidate.artist, ...(candidate.artists ?? [])].join(" "))) {
    return { score: 0.7, ok: true };
  }

  const qTokens = tokenizeMusicMatch(raw).filter((t) => t !== "and" && t.length > 1);
  const artistStrings = [
    candidate.artist,
    ...(candidate.artists ?? []),
    (candidate.artists ?? []).join(" "),
  ].filter(Boolean);
  const cBlob = artistStrings.join(" ");
  const cTokens = tokenizeMusicMatch(cBlob).filter((t) => t !== "and" && t.length > 1);

  const coverage = tokenCoverage(qTokens, cTokens);
  const overlap = tokenOverlap(qTokens, cTokens);
  const sim = stringSimilarity(raw, candidate.artist);
  const score = Math.max(coverage, overlap, sim);

  // Require most query artist tokens to appear somewhere in the candidate artists.
  if (coverage < ARTIST_MIN_SCORE && score < 0.75) {
    return { score, ok: false, reason: `Artist mismatch (coverage ${coverage.toFixed(2)}).` };
  }
  if (qTokens.length >= 2 && coverage < 0.5) {
    return { score, ok: false, reason: `Artist tokens missing (coverage ${coverage.toFixed(2)}).` };
  }
  if (score < ARTIST_MIN_SCORE) {
    return { score, ok: false, reason: `Artist similarity too low (${score.toFixed(2)}).` };
  }
  return { score, ok: true };
}

export function scoreSpotifyCandidate(
  input: { title: string; artist?: string | null },
  candidate: SpotifyMatchCandidate,
): { ok: boolean; score: number; reason: string } {
  const allowCoverish = wantsCoverishVersion(input.title, input.artist);
  if (isKaraokeishCandidate(candidate, allowCoverish)) {
    return { ok: false, score: 0, reason: "Rejected karaoke/tribute/cover-style candidate." };
  }

  const allowRemix = wantsRemixVersion(input.title, input.artist);
  if (isRemixishCandidate(candidate, allowRemix)) {
    return { ok: false, score: 0, reason: "Rejected unrequested remix/alt-mix candidate." };
  }

  if (wantsCleanVersion(input.title, input.artist) && candidate.explicit === true) {
    return { ok: false, score: 0, reason: "Rejected explicit track because input asked for clean/radio edit." };
  }

  // Score against the cleaned query title so "Artist - Song" inputs compare the real song name.
  const queryTitle = cleanMusicSearchTitle(input.title, input.artist);
  const title = titleScore(queryTitle, candidate.title);
  if (!title.ok) {
    return { ok: false, score: title.score, reason: title.reason ?? "Title did not match." };
  }

  const artist = artistScore(input.artist, candidate, { allowCoverish });
  if (!artist.ok) {
    return { ok: false, score: artist.score, reason: artist.reason ?? "Artist did not match." };
  }

  const score = title.score * 0.65 + artist.score * 0.35;
  return {
    ok: true,
    score,
    reason: `Verified title+artist (score ${score.toFixed(2)}).`,
  };
}

/** Pick the highest-scoring candidate that passes strict title+artist verification. */
export function pickStrictSpotifyMatch(
  input: { title: string; artist?: string | null },
  candidates: SpotifyMatchCandidate[],
): SpotifyMatchResult {
  if (!candidates.length) {
    return { status: "manual_fallback", reason: "No Spotify candidates returned." };
  }

  const wantsClean = wantsCleanVersion(input.title, input.artist);
  let best: { candidate: SpotifyMatchCandidate; score: number; reason: string } | null = null;
  const rejections: string[] = [];

  for (const candidate of candidates) {
    const scored = scoreSpotifyCandidate(input, candidate);
    if (!scored.ok) {
      rejections.push(`${candidate.title} — ${scored.reason}`);
      continue;
    }
    // Prefer non-explicit when the input asked for clean (even if explicit slipped through as unknown).
    const preferBoost = wantsClean && candidate.explicit === false ? 0.02 : 0;
    const score = scored.score + preferBoost;
    if (!best || score > best.score) {
      best = { candidate, score, reason: scored.reason };
    }
  }

  if (!best) {
    const reason = wantsClean
      ? "No verified non-explicit Spotify match; keeping manual."
      : rejections[0]
        ? `No verified Spotify match (${rejections[0]}).`
        : "No verified Spotify match.";
    return { status: "manual_fallback", reason };
  }

  return {
    status: "matched",
    candidate: best.candidate,
    score: best.score,
    reason: best.reason,
  };
}

export type MusicSearchFn = (
  query: string,
  opts: { providers: ["spotify"]; limit: number },
) => Promise<{
  results: Array<{
    providerId: string;
    title: string;
    artist: string;
    album?: string | null;
    artworkUrl?: string | null;
    previewUrl?: string | null;
    externalUrl?: string | null;
    durationMs?: number | null;
    isrc?: string | null;
    explicit?: boolean | null;
  }>;
}>;

export async function matchSpotifyTrackStrict(
  title: string,
  artist: string | null | undefined,
  searchFn?: MusicSearchFn,
): Promise<SpotifyMatchResult> {
  const search = searchFn ?? (async (q, opts) => {
    const { searchMusic } = await import("@/lib/music");
    return searchMusic(q, opts);
  });

  const query = buildSpotifySearchQuery(title, artist);
  if (!query) return { status: "manual_fallback", reason: "Empty search query." };

  try {
    const result = await search(query, { providers: ["spotify"], limit: 10 });
    const candidates: SpotifyMatchCandidate[] = (result.results ?? []).map((hit) => ({
      providerId: hit.providerId,
      title: hit.title,
      artist: hit.artist,
      artists: hit.artist ? hit.artist.split(",").map((a) => a.trim()).filter(Boolean) : [],
      album: hit.album ?? null,
      artworkUrl: hit.artworkUrl ?? null,
      previewUrl: hit.previewUrl ?? null,
      externalUrl: hit.externalUrl ?? null,
      durationMs: hit.durationMs ?? null,
      isrc: hit.isrc ?? null,
      explicit: hit.explicit ?? null,
    }));
    return pickStrictSpotifyMatch({ title, artist }, candidates);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Spotify search failed.";
    return { status: "manual_fallback", reason: message };
  }
}

function applySpotifyMatchToRow(row: PlannedSongRow, match: SpotifyMatchResult): void {
  if (match.status === "matched") {
    const hit = match.candidate;
    row.provider = "spotify";
    row.provider_id = hit.providerId;
    // Keep the couple's original title/artist; refresh artwork from Spotify when available
    // so dead Vibo/Anghami/Audius hosts get replaced by i.scdn.co.
    row.artwork_url = resolveMatchedArtworkUrl(row.artwork_url, hit.artworkUrl);
    row.preview_url = row.preview_url || hit.previewUrl || null;
    row.external_url = row.external_url || hit.externalUrl || null;
    row.album = row.album || hit.album || null;
    row.duration_ms = row.duration_ms ?? hit.durationMs ?? null;
    row.isrc = row.isrc || hit.isrc || null;
    row.matched_spotify = true;
    row.match_status = "matched";
    row.match_reason = match.reason;
    row.matched_spotify_title = hit.title;
    row.matched_spotify_artist = hit.artist;
    return;
  }
  row.provider = "manual";
  row.provider_id = null;
  row.matched_spotify = false;
  row.match_status = "manual_fallback";
  row.match_reason = match.reason;
  row.matched_spotify_title = null;
  row.matched_spotify_artist = null;
}

export async function savePlannerAnswers(
  admin: SupabaseClient,
  eventId: string,
  answers: SaveAnswerItem[],
  opts: { overwrite?: boolean } = {},
): Promise<SaveAnswersResult> {
  const overwrite = opts.overwrite === true;
  if (!answers.length) {
    return { saved: 0, skipped: 0, errors: [], results: [] };
  }

  const questionIds = [...new Set(answers.map((a) => String(a.question_id ?? "").trim()).filter(Boolean))];
  const [{ data: questions, error: qErr }, { data: existing, error: aErr }] = await Promise.all([
    admin.from("planning_questions").select("id").eq("event_id", eventId).in("id", questionIds),
    admin.from("planning_question_answers").select("question_id, answer").eq("event_id", eventId).in("question_id", questionIds),
  ]);
  if (qErr) throw new Error(qErr.message);
  if (aErr) throw new Error(aErr.message);

  const known = new Set((questions ?? []).map((q) => q.id as string));
  const existingMap = new Map<string, string | null>();
  for (const row of existing ?? []) {
    existingMap.set(row.question_id as string, (row.answer as string | null) ?? null);
  }

  const planned = planAnswerWrites(answers, existingMap, known, overwrite);
  const now = new Date().toISOString();
  const results: SaveAnswersResult["results"] = [];

  for (const id of planned.skipped) {
    results.push({ question_id: id, status: "skipped" });
  }
  for (const err of planned.errors) {
    results.push({ question_id: err.question_id, status: "error", error: err.error });
  }

  let saved = 0;
  for (const row of planned.toUpsert) {
    const { error } = await admin.from("planning_question_answers").upsert(
      {
        question_id: row.question_id,
        event_id: eventId,
        answer: row.answer,
        updated_at: now,
      },
      { onConflict: "question_id" },
    );
    if (error) {
      results.push({ question_id: row.question_id, status: "error", error: error.message });
      planned.errors.push({ question_id: row.question_id, error: error.message });
      continue;
    }
    saved += 1;
    results.push({ question_id: row.question_id, status: "saved" });
  }

  return {
    saved,
    skipped: planned.skipped.length,
    errors: planned.errors,
    results,
  };
}

export type SongMatchReport = {
  id: string;
  title: string;
  artist: string | null;
  sort_order: number;
  provider: string;
  provider_id: string | null;
  matched_spotify: boolean;
  match_status: PlannedSongRow["match_status"];
  match_reason: string | null;
  matched_spotify_title: string | null;
  matched_spotify_artist: string | null;
};

export type AddSongsResult = {
  added: number;
  skipped: number;
  matched_spotify: number;
  manual_fallback: number;
  errors: { index: number; title?: string; error: string }[];
  songs: SongMatchReport[];
  skipped_songs: { title: string; artist: string | null; reason: string }[];
};

export async function addPlannerSongs(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
  songs: AddSongItem[],
  opts: { match_spotify?: boolean; searchFn?: MusicSearchFn } = {},
): Promise<AddSongsResult> {
  const { data: section, error: secErr } = await admin
    .from("planning_sections")
    .select("id, songs_enabled, deleted_by_host_at")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (secErr) throw new Error(secErr.message);
  if (!section || section.deleted_by_host_at) throw new Error("That section is not on this event.");
  if (!section.songs_enabled) throw new Error("Songs are not enabled on that section.");

  const { data: existingSongs, error: songErr } = await admin
    .from("planning_songs")
    .select("id, title, artist, sort_order")
    .eq("event_id", eventId)
    .eq("section_id", sectionId)
    .is("hidden_at", null)
    .order("sort_order", { ascending: false });
  if (songErr) throw new Error(songErr.message);

  const existingKeys = new Set(
    (existingSongs ?? []).map((s) => songKey(String(s.title ?? ""), (s.artist as string | null) ?? null)),
  );
  const startOrder = ((existingSongs?.[0]?.sort_order as number | undefined) ?? -1) + 1;
  const planned = planSongWrites(songs, existingKeys, startOrder);

  if (opts.match_spotify === true) {
    for (const row of planned.toInsert) {
      if (row.provider === "spotify" && row.provider_id) continue;
      const match = await matchSpotifyTrackStrict(row.title, row.artist, opts.searchFn);
      applySpotifyMatchToRow(row, match);
    }
  }

  const inserted: AddSongsResult["songs"] = [];
  const errors = [...planned.errors];

  for (const [i, row] of planned.toInsert.entries()) {
    const { data: created, error } = await admin
      .from("planning_songs")
      .insert({
        section_id: sectionId,
        event_id: eventId,
        provider: row.provider,
        provider_id: row.provider_id,
        isrc: row.isrc,
        title: row.title,
        artist: row.artist,
        album: row.album,
        artwork_url: row.artwork_url,
        duration_ms: row.duration_ms,
        preview_url: row.preview_url,
        external_url: row.external_url,
        note: row.note,
        must_play: row.must_play,
        do_not_play: row.do_not_play,
        sort_order: row.sort_order,
      })
      .select("id")
      .single();
    if (error) {
      errors.push({ index: i, title: row.title, error: error.message });
      continue;
    }
    inserted.push({
      id: created.id as string,
      title: row.title,
      artist: row.artist,
      sort_order: row.sort_order,
      provider: row.provider,
      provider_id: row.provider_id,
      matched_spotify: row.matched_spotify,
      match_status: row.match_status,
      match_reason: row.match_reason,
      matched_spotify_title: row.matched_spotify_title,
      matched_spotify_artist: row.matched_spotify_artist,
    });
  }

  return {
    added: inserted.length,
    skipped: planned.skipped.length,
    matched_spotify: inserted.filter((s) => s.matched_spotify).length,
    manual_fallback: inserted.filter((s) => s.match_status === "manual_fallback").length,
    errors,
    songs: inserted,
    skipped_songs: planned.skipped,
  };
}

/** Spotify metadata fields cleared when reverting to manual. */
export const SPOTIFY_CLEAR_FIELDS = {
  provider: "manual" as const,
  provider_id: null,
  preview_url: null,
  external_url: null,
  album: null,
  duration_ms: null,
  isrc: null,
};

export type UpdateSongInput = {
  title?: string | null;
  artist?: string | null;
  notes?: string | null;
  note?: string | null;
  comment?: string | null;
  is_must_play?: boolean;
  is_do_not_play?: boolean;
  must_play?: boolean;
  do_not_play?: boolean;
  sort_order?: number | null;
  artwork_url?: string | null;
  cover_art_url?: string | null;
  preview_url?: string | null;
  external_url?: string | null;
  album?: string | null;
  duration_ms?: number | null;
  isrc?: string | null;
  spotify_id?: string | null;
  spotify_uri?: string | null;
  provider?: "spotify" | "apple" | "youtube" | "manual" | null;
  provider_id?: string | null;
  clear_spotify?: boolean;
  rematch_spotify?: boolean;
};

export function buildSongUpdatePatch(
  existing: {
    title: string;
    artist: string | null;
    note: string | null;
    artwork_url: string | null;
    provider: string;
    provider_id: string | null;
  },
  input: UpdateSongInput,
  rematch?: SpotifyMatchResult | null,
): { patch: Record<string, unknown>; match_status: string | null; match_reason: string | null; matched_spotify_title: string | null; matched_spotify_artist: string | null } {
  const patch: Record<string, unknown> = {};
  let match_status: string | null = null;
  let match_reason: string | null = null;
  let matched_spotify_title: string | null = null;
  let matched_spotify_artist: string | null = null;

  if ("title" in input && input.title != null) {
    const title = String(input.title).trim();
    if (!title) throw new Error("Song title is required.");
    patch.title = title;
  }
  if ("artist" in input) {
    patch.artist = input.artist == null ? null : String(input.artist).trim() || null;
  }
  if ("notes" in input || "note" in input || "comment" in input) {
    const noteRaw = input.note ?? input.notes ?? input.comment ?? null;
    patch.note = noteRaw == null ? null : String(noteRaw).trim() || null;
  }
  if ("is_must_play" in input || "must_play" in input) {
    patch.must_play = input.is_must_play === true || input.must_play === true;
  }
  if ("is_do_not_play" in input || "do_not_play" in input) {
    patch.do_not_play = input.is_do_not_play === true || input.do_not_play === true;
  }
  if ("sort_order" in input && typeof input.sort_order === "number" && Number.isFinite(input.sort_order)) {
    patch.sort_order = input.sort_order;
  }
  if ("artwork_url" in input || "cover_art_url" in input) {
    const art = input.cover_art_url ?? input.artwork_url ?? null;
    patch.artwork_url = art == null ? null : String(art).trim() || null;
  }
  for (const key of ["preview_url", "external_url", "album", "isrc"] as const) {
    if (key in input) {
      const v = input[key];
      patch[key] = v == null ? null : String(v).trim() || null;
    }
  }
  if ("duration_ms" in input) {
    patch.duration_ms = typeof input.duration_ms === "number" && Number.isFinite(input.duration_ms) ? input.duration_ms : null;
  }

  if (input.clear_spotify === true) {
    Object.assign(patch, SPOTIFY_CLEAR_FIELDS);
    match_status = "cleared";
    match_reason = "Cleared Spotify link; kept title/artist/artwork.";
  } else if (rematch) {
    if (rematch.status === "matched") {
      const hit = rematch.candidate;
      patch.provider = "spotify";
      patch.provider_id = hit.providerId;
      patch.preview_url = hit.previewUrl ?? null;
      patch.external_url = hit.externalUrl ?? null;
      patch.album = hit.album ?? null;
      patch.duration_ms = hit.durationMs ?? null;
      patch.isrc = hit.isrc ?? null;
      if (!("artwork_url" in patch) && hit.artworkUrl) {
        // Replace missing or non-Spotify (Vibo/Anghami/Audius) artwork with Spotify's CDN.
        patch.artwork_url = hit.artworkUrl;
      }
      match_status = "matched";
      match_reason = rematch.reason;
      matched_spotify_title = hit.title;
      matched_spotify_artist = hit.artist;
    } else {
      Object.assign(patch, SPOTIFY_CLEAR_FIELDS);
      match_status = "manual_fallback";
      match_reason = rematch.reason;
    }
  } else {
    const spotifyId = extractSpotifyId(input);
    if (spotifyId) {
      patch.provider = "spotify";
      patch.provider_id = spotifyId;
    } else if (input.provider === "manual" || input.provider === "apple" || input.provider === "youtube" || input.provider === "spotify") {
      patch.provider = input.provider;
      if ("provider_id" in input) {
        patch.provider_id = input.provider_id == null ? null : String(input.provider_id).trim() || null;
      }
    }
  }

  if (!Object.keys(patch).length) throw new Error("No song fields were provided.");
  // Never overwrite couple title/artist with Spotify names.
  void existing;
  return { patch, match_status, match_reason, matched_spotify_title, matched_spotify_artist };
}

export async function updatePlannerSong(
  admin: SupabaseClient,
  eventId: string,
  songId: string,
  input: UpdateSongInput,
  opts: { searchFn?: MusicSearchFn } = {},
): Promise<Record<string, unknown>> {
  const { data: song, error } = await admin
    .from("planning_songs")
    .select("id, event_id, section_id, title, artist, note, artwork_url, provider, provider_id, preview_url, external_url, album, duration_ms, isrc, must_play, do_not_play, sort_order")
    .eq("id", songId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!song) throw new Error("That song is not on this event.");

  let rematch: SpotifyMatchResult | null = null;
  if (input.rematch_spotify === true) {
    const title = ("title" in input && input.title != null ? String(input.title).trim() : String(song.title ?? ""));
    const artist =
      "artist" in input
        ? (input.artist == null ? null : String(input.artist).trim() || null)
        : ((song.artist as string | null) ?? null);
    rematch = await matchSpotifyTrackStrict(title, artist, opts.searchFn);
  }

  const built = buildSongUpdatePatch(
    {
      title: String(song.title ?? ""),
      artist: (song.artist as string | null) ?? null,
      note: (song.note as string | null) ?? null,
      artwork_url: (song.artwork_url as string | null) ?? null,
      provider: String(song.provider ?? "manual"),
      provider_id: (song.provider_id as string | null) ?? null,
    },
    input,
    rematch,
  );

  const { error: upErr } = await admin
    .from("planning_songs")
    .update(built.patch)
    .eq("id", songId)
    .eq("event_id", eventId);
  if (upErr) throw new Error(upErr.message);

  return {
    ok: true,
    song_id: songId,
    event_id: eventId,
    ...built.patch,
    match_status: built.match_status,
    match_reason: built.match_reason,
    matched_spotify_title: built.matched_spotify_title,
    matched_spotify_artist: built.matched_spotify_artist,
  };
}

export async function deletePlannerSongs(
  admin: SupabaseClient,
  eventId: string,
  songIds: string[],
): Promise<{ ok: true; deleted: number; deleted_ids: string[] }> {
  const ids = [...new Set(songIds.map((id) => String(id).trim()).filter(Boolean))];
  if (!ids.length) throw new Error("song_ids is required.");
  for (const id of ids) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`Invalid song_id: ${id}`);
  }

  const { data: rows, error } = await admin
    .from("planning_songs")
    .select("id, event_id")
    .in("id", ids);
  if (error) throw new Error(error.message);

  const found = new Map((rows ?? []).map((r) => [r.id as string, r.event_id as string]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`Song(s) not found: ${missing.join(", ")}`);
  const wrongEvent = ids.filter((id) => found.get(id) !== eventId);
  if (wrongEvent.length) throw new Error(`Song(s) do not belong to this event: ${wrongEvent.join(", ")}`);

  const { error: delErr } = await admin.from("planning_songs").delete().in("id", ids).eq("event_id", eventId);
  if (delErr) throw new Error(delErr.message);
  return { ok: true, deleted: ids.length, deleted_ids: ids };
}

export type RematchSongDetail = {
  song_id: string;
  title: string;
  artist: string | null;
  section_id: string;
  action: "kept_verified" | "updated_match" | "reverted_to_manual" | "stayed_manual";
  match_reason: string | null;
  matched_spotify_title?: string | null;
  matched_spotify_artist?: string | null;
  previous_provider?: string | null;
  previous_provider_id?: string | null;
};

export type RematchSongsResult = {
  dry_run: boolean;
  total: number;
  kept_verified: number;
  updated_match: number;
  reverted_to_manual: number;
  stayed_manual: number;
  changes: RematchSongDetail[];
};

export function decideRematchAction(
  song: { provider: string; provider_id: string | null; artwork_url?: string | null },
  match: SpotifyMatchResult,
): RematchSongDetail["action"] {
  const hadSpotify = song.provider === "spotify" && Boolean(song.provider_id);
  if (match.status === "matched") {
    if (hadSpotify && song.provider_id === match.candidate.providerId) {
      // Same verified Spotify track, but artwork is missing or still on a dead Vibo host.
      if (match.candidate.artworkUrl && needsSpotifyArtworkRefresh(song.artwork_url)) {
        return "updated_match";
      }
      return "kept_verified";
    }
    return "updated_match";
  }
  if (hadSpotify) return "reverted_to_manual";
  return "stayed_manual";
}

export async function rematchPlannerSongs(
  admin: SupabaseClient,
  eventId: string,
  opts: { section_id?: string | null; dry_run?: boolean; searchFn?: MusicSearchFn } = {},
): Promise<RematchSongsResult> {
  const dryRun = opts.dry_run === true;
  let q = admin
    .from("planning_songs")
    .select("id, section_id, title, artist, artwork_url, provider, provider_id, note, must_play, do_not_play, sort_order")
    .eq("event_id", eventId)
    .is("hidden_at", null)
    .order("sort_order", { ascending: true });
  if (opts.section_id) q = q.eq("section_id", opts.section_id);

  const { data: songs, error } = await q;
  if (error) throw new Error(error.message);

  const summary: RematchSongsResult = {
    dry_run: dryRun,
    total: (songs ?? []).length,
    kept_verified: 0,
    updated_match: 0,
    reverted_to_manual: 0,
    stayed_manual: 0,
    changes: [],
  };

  for (const song of songs ?? []) {
    const title = String(song.title ?? "");
    const artist = (song.artist as string | null) ?? null;
    const match = await matchSpotifyTrackStrict(title, artist, opts.searchFn);
    const action = decideRematchAction(
      {
        provider: String(song.provider ?? "manual"),
        provider_id: (song.provider_id as string | null) ?? null,
        artwork_url: (song.artwork_url as string | null) ?? null,
      },
      match,
    );

    summary[action] += 1;

    if (action === "kept_verified" || action === "stayed_manual") {
      continue;
    }

    const detail: RematchSongDetail = {
      song_id: song.id as string,
      title,
      artist,
      section_id: song.section_id as string,
      action,
      match_reason: match.status === "matched" ? match.reason : match.reason,
      previous_provider: (song.provider as string | null) ?? null,
      previous_provider_id: (song.provider_id as string | null) ?? null,
    };

    if (match.status === "matched") {
      detail.matched_spotify_title = match.candidate.title;
      detail.matched_spotify_artist = match.candidate.artist;
      if (!dryRun) {
        const patch: Record<string, unknown> = {
          provider: "spotify",
          provider_id: match.candidate.providerId,
          preview_url: match.candidate.previewUrl ?? null,
          external_url: match.candidate.externalUrl ?? null,
          album: match.candidate.album ?? null,
          duration_ms: match.candidate.durationMs ?? null,
          isrc: match.candidate.isrc ?? null,
        };
        if (match.candidate.artworkUrl) {
          patch.artwork_url = match.candidate.artworkUrl;
        }
        const { error: upErr } = await admin
          .from("planning_songs")
          .update(patch)
          .eq("id", song.id)
          .eq("event_id", eventId);
        if (upErr) throw new Error(upErr.message);
      }
    } else if (!dryRun) {
      const { error: upErr } = await admin
        .from("planning_songs")
        .update({ ...SPOTIFY_CLEAR_FIELDS })
        .eq("id", song.id)
        .eq("event_id", eventId);
      if (upErr) throw new Error(upErr.message);
    }

    summary.changes.push(detail);
  }

  return summary;
}

export async function updatePlannerSectionFields(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
  input: {
    client_notes?: string | null;
    staff_notes?: string | null;
    time_label?: string | null;
    module?: string | null;
    title?: string | null;
    [key: string]: unknown;
  },
): Promise<Record<string, unknown>> {
  const { data: existing, error: findErr } = await admin
    .from("planning_sections")
    .select("id")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (findErr) throw new Error(findErr.message);
  if (!existing) throw new Error("That section is not on this event.");

  const patch: Record<string, unknown> = {};
  const out: Record<string, unknown> = {};

  if ("client_notes" in input) {
    const raw = input.client_notes == null ? "" : stripAccidentalHtml(String(input.client_notes));
    const parsed = parsePlanningNote(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    patch.client_notes = parsed.value;
    out.client_notes = parsed.value;
  }
  if ("time_label" in input) {
    const label = input.time_label == null ? null : String(input.time_label).trim() || null;
    patch.time_label = label;
    if (label) patch.time_enabled = true;
    out.time_label = label;
  }
  if ("module" in input) {
    const mod = input.module == null ? null : String(input.module).trim() || null;
    patch.module = mod;
    out.module = mod;
  }
  if ("title" in input && input.title != null) {
    const title = String(input.title).trim();
    if (!title) throw new Error("A section needs a title.");
    patch.title = title;
    out.title = title;
  }

  // Pass through known settings keys already supported by updateEventSection.
  for (const key of [
    "icon", "intro", "section_type", "guest_enabled", "song_limit", "must_play_limit",
    "songs_enabled", "questions_enabled", "notes_enabled", "time_enabled",
    "is_playlist", "on_timeline", "on_music",
  ] as const) {
    if (key in input && !(key in patch)) patch[key] = input[key];
  }

  if (Object.keys(patch).length) {
    const { error } = await admin.from("planning_sections").update(patch).eq("id", sectionId).eq("event_id", eventId);
    if (error) throw new Error(error.message);
  }

  if ("staff_notes" in input) {
    const raw = input.staff_notes == null ? "" : stripAccidentalHtml(String(input.staff_notes));
    const parsed = parsePlanningNote(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    const { error } = await admin.from("planning_section_staff_notes").upsert(
      { section_id: sectionId, event_id: eventId, body: parsed.value, updated_at: new Date().toISOString() },
      { onConflict: "section_id" },
    );
    if (error) throw new Error(error.message);
    out.staff_notes = parsed.value;
  }

  if (!Object.keys(out).length && !Object.keys(patch).length) {
    throw new Error("No section settings were provided.");
  }
  return { ok: true, ...out, ...patch };
}

export async function deletePlannerSection(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
): Promise<{ ok: true; deleted_id: string; title: string | null }> {
  const { data: sec, error: findErr } = await admin
    .from("planning_sections")
    .select("id, title")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (findErr) throw new Error(findErr.message);
  if (!sec) throw new Error("That section is not on this event.");

  const { error } = await admin.from("planning_sections").delete().eq("id", sectionId).eq("event_id", eventId);
  if (error) throw new Error(error.message);
  return { ok: true, deleted_id: sectionId, title: (sec.title as string | null) ?? null };
}

/** Attach a library planner section (e.g. Photo-booth module) without billing. */
export async function attachLibraryPlannerSection(
  admin: SupabaseClient,
  eventId: string,
  opts: {
    template_section_id?: string | null;
    module?: string | null;
    after_sort_order?: number | null;
  },
): Promise<{ ok: true; section_id: string; template_section_id: string; title: string | null; module: string | null; already_present?: boolean }> {
  let templateSectionId = opts.template_section_id?.trim() || null;
  const moduleName = opts.module?.trim() || null;

  if (!templateSectionId && moduleName) {
    const { data: libraryTemplates, error: libErr } = await admin
      .from("planning_templates")
      .select("id")
      .eq("is_library", true);
    if (libErr) throw new Error(libErr.message);
    const libraryIds = (libraryTemplates ?? []).map((t) => t.id as string);
    if (!libraryIds.length) throw new Error(`No library section found for module "${moduleName}".`);
    const { data: lib, error } = await admin
      .from("planning_template_sections")
      .select("id, title, module")
      .eq("module", moduleName)
      .in("template_id", libraryIds)
      .order("sort_order")
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!lib) throw new Error(`No library section found for module "${moduleName}".`);
    templateSectionId = lib.id as string;
  }

  if (!templateSectionId) {
    throw new Error("Provide template_section_id or module (e.g. photobooth).");
  }

  const { data: ts, error: tsErr } = await admin
    .from("planning_template_sections")
    .select("id, title, module")
    .eq("id", templateSectionId)
    .maybeSingle();
  if (tsErr) throw new Error(tsErr.message);
  if (!ts) throw new Error("Library / template section not found.");

  const { data: existing } = await admin
    .from("planning_sections")
    .select("id, title, module")
    .eq("event_id", eventId)
    .eq("template_section_id", templateSectionId)
    .maybeSingle();
  if (existing) {
    return {
      ok: true,
      section_id: existing.id as string,
      template_section_id: templateSectionId,
      title: (existing.title as string | null) ?? (ts.title as string | null),
      module: (existing.module as string | null) ?? (ts.module as string | null),
      already_present: true,
    };
  }

  // Also dedupe by module for photobooth when template_section_id differs.
  if (ts.module) {
    const { data: byModule } = await admin
      .from("planning_sections")
      .select("id, title, module, template_section_id")
      .eq("event_id", eventId)
      .eq("module", ts.module)
      .limit(1)
      .maybeSingle();
    if (byModule) {
      return {
        ok: true,
        section_id: byModule.id as string,
        template_section_id: (byModule.template_section_id as string | null) ?? templateSectionId,
        title: (byModule.title as string | null) ?? (ts.title as string | null),
        module: (byModule.module as string | null) ?? (ts.module as string | null),
        already_present: true,
      };
    }
  }

  let after = opts.after_sort_order;
  if (after == null) {
    const { data: last } = await admin
      .from("planning_sections")
      .select("sort_order")
      .eq("event_id", eventId)
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    after = ((last?.sort_order as number | undefined) ?? -1);
  }

  const { addLibrarySectionToEvent } = await import("@/lib/planning");
  const sectionId = await addLibrarySectionToEvent(eventId, templateSectionId, after);
  if (!sectionId) throw new Error("Could not attach library section.");
  void admin;

  return {
    ok: true,
    section_id: sectionId,
    template_section_id: templateSectionId,
    title: (ts.title as string | null) ?? null,
    module: (ts.module as string | null) ?? null,
  };
}
