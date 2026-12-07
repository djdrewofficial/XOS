import {
  isCleanVersion,
  isExplicitVersion,
  normalizeSong,
  stringSimilarity,
  type NormalizedSong,
} from "./normalize";

export type MatchRequest = {
  id: string;
  title: string;
  artist?: string | null;
  isrc?: string | null;
  durationMs?: number | null;
  mustPlay?: boolean;
  doNotPlay?: boolean;
};

export type MatchCandidateTrack = {
  id: string;
  title?: string | null;
  artist?: string | null;
  isrc?: string | null;
  durationMs?: number | null;
  bpm?: number | null;
  relativePath: string;
  versionTags?: string[];
  playCountSerato?: number;
};

export type MatchReason = {
  code: string;
  detail?: string;
  weight: number;
};

export type ScoredMatch = {
  trackId: string;
  score: number;
  reasons: MatchReason[];
  versionLabel: "clean" | "explicit" | "unknown";
  relativePath: string;
  bpm: number | null;
  durationMs: number | null;
  normalized: NormalizedSong;
};

export type MatchOptions = {
  topN?: number;
  requestBpm?: number | null;
};

type PreparedTrack = {
  track: MatchCandidateTrack;
  cand: NormalizedSong;
  tags: string[];
  isrc: string | null;
};

function versionLabel(tags: string[]): "clean" | "explicit" | "unknown" {
  if (isCleanVersion(tags)) return "clean";
  if (isExplicitVersion(tags)) return "explicit";
  return "unknown";
}

function durationScore(reqMs: number | null | undefined, candMs: number | null | undefined): number {
  if (reqMs == null || candMs == null || reqMs <= 0 || candMs <= 0) return 0;
  const delta = Math.abs(reqMs - candMs) / 1000;
  if (delta <= 2) return 8;
  if (delta <= 3) return 5;
  if (delta <= 6) return 2;
  return -4;
}

function bpmScore(reqBpm: number | null | undefined, candBpm: number | null | undefined): number {
  if (reqBpm == null || candBpm == null || reqBpm <= 0 || candBpm <= 0) return 0;
  const delta = Math.abs(reqBpm - candBpm);
  if (delta <= 1) return 4;
  if (delta <= 2) return 2;
  return 0;
}

/** Untagged files: take "Artist - Title" (minus a leading track number) from the file name. */
export function titleArtistFromPath(relativePath: string): { title: string; artist: string } {
  const base = relativePath.split("/").pop() ?? "";
  const stem = base.replace(/\.[^.]+$/, "").replace(/^\d{1,3}\s*[-._)]?\s+/, "").trim();
  const dash = stem.indexOf(" - ");
  if (dash > 0) return { artist: stem.slice(0, dash).trim(), title: stem.slice(dash + 3).trim() };
  return { title: stem, artist: "" };
}

function prepareTrack(track: MatchCandidateTrack): PreparedTrack {
  let title = track.title?.trim() ?? "";
  let artist = track.artist?.trim() ?? "";
  if (!title) {
    const fromPath = titleArtistFromPath(track.relativePath);
    title = fromPath.title;
    artist = artist || fromPath.artist;
  }
  const cand = normalizeSong(title, artist);
  const tags = track.versionTags?.length ? [...track.versionTags].sort() : cand.versionTags;
  cand.versionTags = tags;
  return { track, cand, tags, isrc: track.isrc?.trim().toUpperCase() || null };
}

function scorePrepared(
  request: MatchRequest,
  req: NormalizedSong,
  prepared: PreparedTrack,
  opts: MatchOptions,
): ScoredMatch {
  const { track, cand, tags } = prepared;
  const reasons: MatchReason[] = [];
  let score = 0;

  if (request.isrc && prepared.isrc && request.isrc.trim().toUpperCase() === prepared.isrc) {
    score += 40;
    reasons.push({ code: "isrc_exact", weight: 40 });
  }

  const titleSim = stringSimilarity(req.title, cand.title);
  const titleWeight = titleSim * 35;
  score += titleWeight;
  reasons.push({ code: "title_similarity", detail: titleSim.toFixed(3), weight: titleWeight });
  if (req.title && req.title === cand.title) {
    score += 10;
    reasons.push({ code: "title_exact", weight: 10 });
  }

  // Two blank artists are not evidence of a match.
  const artistSim = req.artist && cand.artist ? stringSimilarity(req.artist, cand.artist) : 0;
  const artistWeight = artistSim * 25;
  score += artistWeight;
  reasons.push({ code: "artist_similarity", detail: artistSim.toFixed(3), weight: artistWeight });
  if (req.artist && req.artist === cand.artist) {
    score += 8;
    reasons.push({ code: "artist_exact", weight: 8 });
  }

  const dur = durationScore(request.durationMs, track.durationMs);
  if (dur !== 0) {
    score += dur;
    reasons.push({ code: "duration", weight: dur });
  }

  const bpm = bpmScore(opts.requestBpm, track.bpm);
  if (bpm !== 0) {
    score += bpm;
    reasons.push({ code: "bpm", weight: bpm });
  }

  const plays = track.playCountSerato ?? 0;
  if (plays > 0) {
    const boost = Math.min(5, Math.log2(plays + 1));
    score += boost;
    reasons.push({ code: "serato_plays", detail: String(plays), weight: boost });
  }

  if (request.doNotPlay) {
    score = Math.min(score, 5);
    reasons.push({ code: "do_not_play", weight: -100 });
  }

  const clamped = Math.max(0, Math.min(100, Number(score.toFixed(3))));
  return {
    trackId: track.id,
    score: clamped,
    reasons,
    versionLabel: versionLabel(tags),
    relativePath: track.relativePath,
    bpm: track.bpm ?? null,
    durationMs: track.durationMs ?? null,
    normalized: cand,
  };
}

export function scoreCandidate(
  request: MatchRequest,
  track: MatchCandidateTrack,
  opts: MatchOptions = {},
): ScoredMatch {
  return scorePrepared(request, normalizeSong(request.title, request.artist ?? ""), prepareTrack(track), opts);
}

function rank(request: MatchRequest, req: NormalizedSong, pool: PreparedTrack[], opts: MatchOptions): ScoredMatch[] {
  const topN = opts.topN ?? 5;
  const scored = pool
    .map((t) => scorePrepared(request, req, t, opts))
    .filter((s) => s.score >= 25)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Prefer clean over explicit on ties
      const order = { clean: 0, unknown: 1, explicit: 2 } as const;
      return order[a.versionLabel] - order[b.versionLabel];
    });
  return scored.slice(0, topN).map((s, i) => ({ ...s, reasons: [...s.reasons, { code: "rank", detail: String(i + 1), weight: 0 }] }));
}

/** Rank candidates for one request. Skips do_not_play requests entirely. */
export function matchRequest(
  request: MatchRequest,
  tracks: MatchCandidateTrack[],
  opts: MatchOptions = {},
): ScoredMatch[] {
  if (request.doNotPlay) return [];
  return rank(request, normalizeSong(request.title, request.artist ?? ""), tracks.map(prepareTrack), opts);
}

/** Index key: first 4 letters of a word, so "dancin"/"dancing" and small
    misspellings past the 4th letter still meet. */
function tokenKeys(n: NormalizedSong): string[] {
  const words = `${n.title} ${n.artist}`.split(" ").filter((w) => w.length >= 2);
  return [...new Set(words.map((w) => w.slice(0, 4)))];
}

/** Match every request against one library. Each track is normalized once and
    only tracks sharing a word prefix (or the ISRC) with a request are scored —
    a library of tens of thousands of files is otherwise songs × tracks work. */
export function matchAll(
  requests: MatchRequest[],
  tracks: MatchCandidateTrack[],
  opts: MatchOptions = {},
): Map<string, ScoredMatch[]> {
  const prepared = tracks.map(prepareTrack);
  const byKey = new Map<string, number[]>();
  const byIsrc = new Map<string, number[]>();
  prepared.forEach((p, i) => {
    for (const k of tokenKeys(p.cand)) {
      const list = byKey.get(k);
      if (list) list.push(i);
      else byKey.set(k, [i]);
    }
    if (p.isrc) {
      const list = byIsrc.get(p.isrc);
      if (list) list.push(i);
      else byIsrc.set(p.isrc, [i]);
    }
  });

  const out = new Map<string, ScoredMatch[]>();
  for (const request of requests) {
    if (request.doNotPlay) {
      out.set(request.id, []);
      continue;
    }
    const req = normalizeSong(request.title, request.artist ?? "");
    const idx = new Set<number>();
    for (const k of tokenKeys(req)) for (const i of byKey.get(k) ?? []) idx.add(i);
    const isrc = request.isrc?.trim().toUpperCase();
    if (isrc) for (const i of byIsrc.get(isrc) ?? []) idx.add(i);
    out.set(request.id, rank(request, req, [...idx].map((i) => prepared[i]!), opts));
  }
  return out;
}
