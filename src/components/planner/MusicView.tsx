"use client";

import { useMemo, useState, useTransition } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faHeart as faHeartSolid,
  faStar as faStarSolid,
  faTrash,
  faNoteSticky,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { faHeart as faHeartOutline, faStar as faStarOutline } from "@fortawesome/free-regular-svg-icons";
import { faSpotify } from "@fortawesome/free-brands-svg-icons";
import type { PlannerRole, PlanningSection, PlanningSong } from "@/lib/planning";
import {
  doNotPlaySongCount,
  isMusicPlaylistSection,
  mustPlayCount,
  totalSongCount,
} from "@/components/planner/plannerModel";
import { isDoNotPlaySectionTitle } from "@/lib/planningNotes";
import MusicSearch from "@/components/planner/MusicSearch";
import SpotifyImport from "@/components/planner/SpotifyImport";
import { PreviewButton } from "@/components/planner/previewPlayer";
import { DoNotPlayText } from "@/components/planner/SectionMomentNotes";
import {
  addSong,
  removeSong,
  updateSongNote,
  reorderSongs,
  toggleLike,
  toggleMustPlay,
  disablePlaylistSync,
} from "@/app/portal/plan/[eventId]/actions";

export default function MusicView({
  eventId,
  sections,
  role,
  doNotPlayNotes = null,
  staffCanEdit = true,
}: {
  eventId: string;
  sections: PlanningSection[];
  role: PlannerRole;
  doNotPlayNotes?: string | null;
  staffCanEdit?: boolean;
}) {
  const playlists = useMemo(
    () => sections.filter(isMusicPlaylistSection).sort((a, b) => a.sort_order - b.sort_order),
    [sections],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const resolvedId =
    selectedId && playlists.some((p) => p.id === selectedId) ? selectedId : (playlists[0]?.id ?? null);
  const selected = playlists.find((p) => p.id === resolvedId) ?? null;
  const songs = totalSongCount(sections);
  const musts = mustPlayCount(sections);
  const dnps = doNotPlaySongCount(sections);
  const isStaff = role === "staff";
  const isGuest = role === "guest";
  const canEdit =
    !!selected &&
    selected.songs_enabled &&
    (isStaff || (!selected.locked && role === "host" && selected.client_editable));
  const canAdd = canEdit || (isGuest && !!selected?.songs_enabled && !selected.locked);
  const atLimit = selected?.song_limit != null && selected.songs.length >= selected.song_limit;
  const mustPlayFull =
    selected?.must_play_limit != null && selected.must_play_count >= selected.must_play_limit;
  const showWho = isStaff || role === "host";
  const isDnp = selected ? isDoNotPlaySectionTitle(selected.title) : false;

  const anySync = playlists.find((p) => p.spotify_sync_playlist_name);

  return (
    <div>
      <div className="xpl-music-hero">
        <div className="xpl-music-hero-copy">
          <p className="xpl-hero-hello">Your wedding soundtrack</p>
          <h1 className="xpl-hero-title" style={{ maxWidth: "14ch" }}>
            {songs} songs curated.
          </h1>
          <div className="mt-4 flex flex-wrap gap-5 text-[11px] font-bold uppercase tracking-[0.14em] text-white/75">
            <span>{playlists.length} Playlists</span>
            <span>{musts} Must Play</span>
            <span className={dnps > 0 ? "text-[#ffb4b4]" : ""}>{dnps} Do Not Play</span>
          </div>
          {anySync?.spotify_synced_at && (
            <p className="mt-3 text-xs font-medium text-[#9dffb0]">
              · Live Spotify sync active · Updated{" "}
              {new Date(anySync.spotify_synced_at).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </p>
          )}
        </div>
        <div className="xpl-vinyl xpl-music-hero-vinyl" aria-hidden />
        <div className="xpl-music-hero-actions">
          {selected && canAdd && !atLimit && (
            <>
              <div className="hidden md:block">
                <MusicSearch eventId={eventId} sectionId={selected.id} onAdd={addSong} />
              </div>
              {canEdit && <SpotifyImport eventId={eventId} sectionId={selected.id} />}
            </>
          )}
        </div>
      </div>

      {playlists.length === 0 ? (
        <div className="xpl-card xpl-card-pad text-sm text-[var(--xpl-ink-3)]">
          Playlist moments will appear here once your DJ opens them for music.
        </div>
      ) : (
        <div className="xpl-split is-music">
          <aside>
            {playlists.map((p) => {
              const dnp = isDoNotPlaySectionTitle(p.title);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`xpl-playlist-item${resolvedId === p.id ? " is-selected" : ""}`}
                  onClick={() => setSelectedId(p.id)}
                >
                  <div className="flex items-center gap-2">
                    {dnp && <FontAwesomeIcon icon={faXmark} className="text-[var(--xpl-red)]" />}
                    <span className="xpl-playlist-title">{p.title}</span>
                  </div>
                  <div className="xpl-playlist-meta">
                    {p.songs.length} song{p.songs.length === 1 ? "" : "s"}
                    {p.must_play_count > 0 ? ` · ${p.must_play_count} Must Play` : ""}
                    {p.song_limit != null ? ` · up to ${p.song_limit}` : ""}
                  </div>
                </button>
              );
            })}
            {doNotPlayNotes && (
              <div className="mt-3 rounded-2xl border border-dashed border-[var(--xpl-line)] p-3 text-xs text-[var(--xpl-ink-2)]">
                <p className="mb-1 font-bold uppercase tracking-wide text-[var(--xpl-ink-3)]">Do Not Play notes</p>
                <DoNotPlayText
                  eventId={eventId}
                  text={doNotPlayNotes}
                  canEdit={isStaff ? staffCanEdit : role === "host"}
                />
              </div>
            )}
          </aside>

          <main className="xpl-card xpl-card-pad min-w-0">
            {selected ? (
              <>
                <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="xpl-serif text-[28px] leading-tight">{selected.title}</h2>
                    <p className="mt-1 text-sm text-[var(--xpl-ink-3)]">
                      {selected.songs.length}
                      {selected.song_limit != null ? ` of ${selected.song_limit}` : ""} songs
                      {selected.must_play_limit != null
                        ? ` · ${selected.must_play_count}/${selected.must_play_limit} must-play`
                        : ""}
                    </p>
                  </div>
                </div>

                {selected.spotify_sync_playlist_name && (
                  <SyncBanner
                    eventId={eventId}
                    sectionId={selected.id}
                    playlistName={selected.spotify_sync_playlist_name}
                    syncedAt={selected.spotify_synced_at}
                    canEdit={canEdit}
                  />
                )}

                {isDnp && doNotPlayNotes && (
                  <div className="mb-4">
                    <DoNotPlayText
                      eventId={eventId}
                      text={doNotPlayNotes}
                      canEdit={isStaff ? staffCanEdit : role === "host"}
                    />
                  </div>
                )}

                {canAdd && !atLimit && (
                  <div className="mb-4 flex flex-wrap items-start gap-2 md:hidden">
                    <MusicSearch eventId={eventId} sectionId={selected.id} onAdd={addSong} />
                    {canEdit && <SpotifyImport eventId={eventId} sectionId={selected.id} />}
                  </div>
                )}

                {selected.songs.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[var(--xpl-line)] p-8 text-center text-sm text-[var(--xpl-ink-3)]">
                    No songs yet. Search above to add your first track.
                  </p>
                ) : (
                  <ul>
                    {selected.songs.map((song, i) => (
                      <TrackRow
                        key={song.id}
                        eventId={eventId}
                        sectionId={selected.id}
                        song={song}
                        index={i}
                        orderedIds={selected.songs.map((s) => s.id)}
                        canEdit={canEdit}
                        canMustPlay={!isGuest && (isStaff || role === "host")}
                        mustPlayFull={!!mustPlayFull}
                        showWhoAdded={showWho}
                      />
                    ))}
                  </ul>
                )}

                {atLimit && (
                  <p className="mt-3 text-xs text-[var(--xpl-ink-3)]">
                    Limited to {selected.song_limit} song{selected.song_limit === 1 ? "" : "s"}.
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-[var(--xpl-ink-3)]">Select a playlist.</p>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function SyncBanner({
  eventId,
  sectionId,
  playlistName,
  syncedAt,
  canEdit,
}: {
  eventId: string;
  sectionId: string;
  playlistName: string;
  syncedAt: string | null;
  canEdit: boolean;
}) {
  const [pending, start] = useTransition();
  const when = syncedAt
    ? new Date(syncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <div className="mb-4 flex items-center gap-3 rounded-xl border border-[#1DB954]/30 bg-[#1DB954]/[0.07] p-3">
      <FontAwesomeIcon icon={faSpotify} className="text-lg text-[#1DB954]" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-[var(--xpl-ink)]">Live-synced with &ldquo;{playlistName}&rdquo;</p>
        <p className="text-xs text-[var(--xpl-ink-3)]">
          Auto-updates from Spotify about every hour{when ? ` · last synced ${when}` : ""}
        </p>
      </div>
      {canEdit && (
        <button
          type="button"
          onClick={() => {
            if (confirm("Stop live-syncing this playlist? The current songs stay, but they will not auto-update anymore."))
              start(() => {
                disablePlaylistSync(eventId, sectionId);
              });
          }}
          disabled={pending}
          className="xpl-btn-soft"
        >
          {pending ? "Stopping…" : "Stop sync"}
        </button>
      )}
    </div>
  );
}

function TrackRow({
  eventId,
  sectionId,
  song,
  index,
  orderedIds,
  canEdit,
  canMustPlay,
  mustPlayFull,
  showWhoAdded,
}: {
  eventId: string;
  sectionId: string;
  song: PlanningSong;
  index: number;
  orderedIds: string[];
  canEdit: boolean;
  canMustPlay: boolean;
  mustPlayFull: boolean;
  showWhoAdded: boolean;
}) {
  const [pending, start] = useTransition();
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(song.note ?? "");
  const [err, setErr] = useState<string | null>(null);
  const initials = (song.artist || song.title || "?").slice(0, 2).toUpperCase();

  function move(dir: -1 | 1) {
    const next = [...orderedIds];
    const j = index + dir;
    if (j < 0 || j >= next.length) return;
    [next[index], next[j]] = [next[j], next[index]];
    start(() => reorderSongs(eventId, sectionId, next));
  }

  return (
    <li className="xpl-track">
      {canEdit && (
        <div className="flex flex-col text-[var(--xpl-ink-3)]">
          <button type="button" onClick={() => move(-1)} disabled={index === 0 || pending} className="disabled:opacity-30">
            ▲
          </button>
          <button
            type="button"
            onClick={() => move(1)}
            disabled={index === orderedIds.length - 1 || pending}
            className="disabled:opacity-30"
          >
            ▼
          </button>
        </div>
      )}
      <div className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--xpl-surface-2)] text-xs font-bold text-[var(--xpl-purple)]">
        {song.artwork_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={song.artwork_url} alt="" className="h-full w-full object-cover" />
        ) : (
          initials
        )}
        <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition hover:opacity-100">
          <PreviewButton id={`music-${song.id}`} title={song.title} artist={song.artist} previewUrl={song.preview_url} size="sm" />
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-[var(--xpl-ink)]">{song.title}</p>
        <p className="truncate text-xs text-[var(--xpl-ink-3)]">
          {[song.artist, song.provider === "spotify" ? "Spotify" : song.provider === "apple" ? "Apple Music" : null]
            .filter(Boolean)
            .join(" · ")}
          {showWhoAdded && song.requested_by_name ? ` · Added by ${song.requested_by_name}` : ""}
        </p>
        {err && <p className="text-xs text-[var(--xpl-red)]">{err}</p>}
        {(noteOpen || song.note) && canEdit && (
          <input
            className="input mt-2 w-full text-sm"
            placeholder="Add a note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => {
              if (note !== (song.note ?? "")) start(() => updateSongNote(eventId, song.id, note));
            }}
          />
        )}
        {!canEdit && song.note && <p className="mt-1 text-xs italic text-[var(--xpl-ink-3)]">&ldquo;{song.note}&rdquo;</p>}
      </div>
      {canMustPlay && (
        <button
          type="button"
          className={song.must_play ? "xpl-pill-gold" : "xpl-btn-soft"}
          disabled={pending || (mustPlayFull && !song.must_play)}
          onClick={() => {
            setErr(null);
            start(async () => {
              const res = await toggleMustPlay(eventId, song.id, !song.must_play);
              if (res && !res.ok) setErr(res.error ?? "Could not update");
            });
          }}
        >
          <FontAwesomeIcon icon={song.must_play ? faStarSolid : faStarOutline} /> {song.must_play ? "Must Play" : "Must"}
        </button>
      )}
      <button
        type="button"
        className="xpl-btn-soft"
        disabled={pending}
        onClick={() => start(() => toggleLike(eventId, song.id, !song.liked_by_me))}
      >
        <FontAwesomeIcon icon={song.liked_by_me ? faHeartSolid : faHeartOutline} className={song.liked_by_me ? "text-[var(--xpl-red)]" : ""} />
        {song.like_count > 0 ? ` ${song.like_count}` : ""}
      </button>
      {canEdit && (
        <>
          <button type="button" className="text-[var(--xpl-ink-3)]" onClick={() => setNoteOpen((o) => !o)} title="Note">
            <FontAwesomeIcon icon={faNoteSticky} />
          </button>
          <button
            type="button"
            className="text-[var(--xpl-ink-3)] hover:text-[var(--xpl-red)]"
            disabled={pending}
            onClick={() => start(() => removeSong(eventId, song.id))}
            title="Remove"
          >
            <FontAwesomeIcon icon={faTrash} />
          </button>
        </>
      )}
    </li>
  );
}
