/* Playlist moments — pure helpers for the couple Music tab.
   A Music-tab playlist is a planning section with songs enabled and
   (song_limit is null/unlimited OR song_limit >= 10). Limits 1–9 are excluded.
   Soft-deleted host sections are omitted. The legacy is_playlist flag is not
   used for this decision. Safe for unit tests. */

export const MUSIC_TAB_PLAYLIST_MIN_SONGS = 10;

export type PlaylistSongInput = {
  id: string;
  sectionId: string;
  title: string;
  artist: string | null;
  note?: string | null;
  externalUrl?: string | null;
  artworkUrl?: string | null;
  previewUrl?: string | null;
  requestedBy?: string | null;
  mustPlay?: boolean;
  doNotPlay?: boolean;
  sortOrder: number;
  likeCount?: number;
  likedByMe?: boolean;
  hidden?: boolean;
};

export type PlaylistSectionInput = {
  id: string;
  title: string;
  songsEnabled: boolean;
  songLimit?: number | null;
  guestEnabled?: boolean;
  deletedByHost?: boolean;
  sortOrder?: number;
};

export type MobilePlaylistSong = {
  id: string;
  title: string;
  artist: string | null;
  note: string | null;
  externalUrl: string | null;
  artworkUrl?: string | null;
  previewUrl?: string | null;
  requestedBy: string | null;
  mustPlay: boolean;
  doNotPlay: boolean;
  sortOrder: number;
  likeCount: number;
  likedByMe: boolean;
  hidden?: boolean;
};

export type MobilePlaylist = {
  sectionId: string;
  title: string;
  songLimit: number | null;
  songs: MobilePlaylistSong[];
};

/** Wedding 2026 titles marked as playlist moments in migration 00241. */
export const WEDDING_2026_PLAYLIST_TITLES = [
  "Ceremony Prelude (Guest Arrival)",
  "Cocktail Vibes",
  "Dinner Music",
  "Dance Floor Suggestions",
] as const;

export const WEDDING_2026_TEMPLATE_ID = "a1c50a27-3fd5-4f4f-95b2-b7ee2d1e7dd7";

/**
 * True when a section belongs on the couple Music tab as its own playlist.
 * Rule: songs_enabled + (song_limit null/unlimited OR >= 10) + not host-deleted.
 * Limits 1–9 do not count.
 */
export function isMusicTabPlaylist(section: {
  songsEnabled?: boolean | null;
  songLimit?: number | null;
  deletedByHost?: boolean | null;
}): boolean {
  if (section.deletedByHost) return false;
  if (!section.songsEnabled) return false;
  const limit = section.songLimit;
  if (limit == null) return true;
  return typeof limit === "number" && Number.isFinite(limit) && limit >= MUSIC_TAB_PLAYLIST_MIN_SONGS;
}

/** Snake_case DB row variant of {@link isMusicTabPlaylist}. */
export function isMusicTabPlaylistRow(row: {
  songs_enabled?: boolean | null;
  song_limit?: number | null;
  deleted_by_host_at?: string | null;
}): boolean {
  return isMusicTabPlaylist({
    songsEnabled: Boolean(row.songs_enabled),
    songLimit: (row.song_limit as number | null | undefined) ?? null,
    deletedByHost: Boolean(row.deleted_by_host_at),
  });
}

/** True when a section title is a clear multi-song playlist moment (heuristic for docs/tests). */
export function titleLooksLikePlaylistMoment(title: string): boolean {
  const t = title.toLowerCase().trim();
  if (!t) return false;
  if (/don'?t play|do not play|must play|slow dance/.test(t)) return false;
  if (/prelude|pre-?ceremony|guest arrival|seating music/.test(t)) return true;
  if (/cocktail/.test(t)) return true;
  if (/dinner/.test(t) && /music|playlist|vibes?/.test(t)) return true;
  if (/^dinner music$/.test(t)) return true;
  if (/dance floor|open dancing|party playlist/.test(t)) return true;
  return false;
}

/**
 * Build the Music-tab playlist list from sections + flat songs.
 * Guests only see guest-enabled playlists. Host-deleted sections are omitted.
 * Songs are ordered by sortOrder within each playlist.
 */
export function buildPlaylists(opts: {
  sections: PlaylistSectionInput[];
  songs: PlaylistSongInput[];
  role?: "staff" | "host" | "guest";
}): MobilePlaylist[] {
  const role = opts.role ?? "host";
  const bySection = new Map<string, PlaylistSongInput[]>();
  for (const song of opts.songs) {
    const list = bySection.get(song.sectionId) ?? [];
    list.push(song);
    bySection.set(song.sectionId, list);
  }

  return opts.sections
    .filter((s) => isMusicTabPlaylist(s))
    .filter((s) => role !== "guest" || s.guestEnabled !== false)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((s) => {
      const songs = (bySection.get(s.id) ?? [])
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(
          (song): MobilePlaylistSong => ({
            id: song.id,
            title: song.title,
            artist: song.artist,
            note: song.note ?? null,
            externalUrl: song.externalUrl ?? null,
            artworkUrl: song.artworkUrl ?? null,
            previewUrl: song.previewUrl ?? null,
            requestedBy: song.requestedBy ?? null,
            mustPlay: Boolean(song.mustPlay),
            doNotPlay: Boolean(song.doNotPlay),
            sortOrder: song.sortOrder,
            likeCount: song.likeCount ?? 0,
            likedByMe: Boolean(song.likedByMe),
            ...(song.hidden != null ? { hidden: song.hidden } : {}),
          }),
        );
      return {
        sectionId: s.id,
        title: s.title,
        songLimit: s.songLimit ?? null,
        songs,
      };
    });
}
