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

export function scoreCandidate(
  request: MatchRequest,
  track: MatchCandidateTrack,
  opts: MatchOptions = {},
): ScoredMatch {
  const reasons: MatchReason[] = [];
  const req = normalizeSong(request.title, request.artist ?? "");
  const tags = track.versionTags?.length
    ? [...track.versionTags].sort()
    : normalizeSong(track.title ?? "", track.artist ?? "").versionTags;
  const cand = normalizeSong(track.title ?? "", track.artist ?? "");
  cand.versionTags = tags;

  let score = 0;

  if (
    request.isrc &&
    track.isrc &&
    request.isrc.trim().toUpperCase() === track.isrc.trim().toUpperCase()
  ) {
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

  const artistSim = stringSimilarity(req.artist, cand.artist);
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

  // Soft preference: prefer clean when both exist is handled by ranking UI;
  // here we only label.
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

/** Rank candidates for one request. Skips do_not_play requests entirely. */
export function matchRequest(
  request: MatchRequest,
  tracks: MatchCandidateTrack[],
  opts: MatchOptions = {},
): ScoredMatch[] {
  if (request.doNotPlay) return [];
  const topN = opts.topN ?? 5;
  const scored = tracks
    .map((t) => scoreCandidate(request, t, opts))
    .filter((s) => s.score >= 25)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Prefer clean over explicit on ties
      const order = { clean: 0, unknown: 1, explicit: 2 } as const;
      return order[a.versionLabel] - order[b.versionLabel];
    });
  return scored.slice(0, topN).map((s, i) => ({ ...s, reasons: [...s.reasons, { code: "rank", detail: String(i + 1), weight: 0 }] }));
}

export function matchAll(
  requests: MatchRequest[],
  tracks: MatchCandidateTrack[],
  opts: MatchOptions = {},
): Map<string, ScoredMatch[]> {
  const out = new Map<string, ScoredMatch[]>();
  for (const req of requests) {
    out.set(req.id, matchRequest(req, tracks, opts));
  }
  return out;
}
