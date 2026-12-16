import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe, requireModule } from "@/lib/auth";
import PrepBoard from "@/components/prep/PrepBoard";
import { loadPrepSongs, resolvePrepView } from "@/lib/library/prep";

export const dynamic = "force-dynamic";

export default async function PrepModePage({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ device?: string; run?: string }>;
}) {
  await requireModule("events", "view");
  const { eventId } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me?.employeeId) notFound();

  const { data: event } = await supabase
    .from("events")
    .select("id, name, event_date")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) notFound();

  const admin = createAdminClient();
  const isAdmin = me.role === "master_admin" || me.role === "admin";

  let devicesQuery = admin
    .from("dj_library_devices")
    .select("id, label, last_seen_at, revoked_at, employee_id")
    .is("revoked_at", null)
    .order("label");
  if (!isAdmin) devicesQuery = devicesQuery.eq("employee_id", me.employeeId);
  const { data: devices, error: devicesError } = await devicesQuery;
  const setupNeeded = Boolean(
    devicesError && /relation|does not exist|schema cache/i.test(devicesError.message),
  );

  const { deviceId, prepRunId } = setupNeeded
    ? { deviceId: null, prepRunId: null }
    : await resolvePrepView(admin, {
        eventId,
        caller: { employeeId: me.employeeId, isAdmin },
        devices: (devices ?? []).map((d) => ({ id: d.id as string })),
        deviceParam: sp.device,
        runParam: sp.run,
      });
  let sections: {
    sectionId: string;
    name: string;
    sortOrder: number;
    missingCount: number;
    songs: {
      planningSongId: string;
      title: string;
      artist: string | null;
      mustPlay: boolean;
      doNotPlay: boolean;
      durationMs: number | null;
      decision: "pick" | "skip" | "missing" | null;
      selectedTrackId: string | null;
      candidates: {
        trackId: string;
        score: number;
        rank: number;
        relativePath: string;
        bpm: number | null;
        durationMs: number | null;
        versionLabel: string | null;
        playCountSerato: number;
        lastPlayedAt: string | null;
      }[];
    }[];
  }[] = [];

  if (!setupNeeded && deviceId) {
    const [{ data: planningSections }, { songs }] = await Promise.all([
      admin
        .from("planning_sections")
        .select("id, title, sort_order, deleted_by_host_at")
        .eq("event_id", eventId)
        .is("deleted_by_host_at", null)
        .order("sort_order"),
      loadPrepSongs(admin, eventId),
    ]);

    let matches: {
      planning_song_id: string;
      track_id: string;
      score: number;
      rank: number;
      version_label: string | null;
      dj_library_tracks: {
        relative_path: string;
        bpm: number | null;
        duration_ms: number | null;
        play_count_serato: number | null;
      } | null;
    }[] = [];
    let selections: {
      planning_song_id: string;
      track_id: string | null;
      decision: string;
    }[] = [];
    const lastPlayedByTrack = new Map<string, string>();

    if (prepRunId) {
      const [m, s] = await Promise.all([
        admin
          .from("dj_prep_matches")
          .select(
            "planning_song_id, track_id, score, rank, version_label, dj_library_tracks(relative_path, bpm, duration_ms, play_count_serato)",
          )
          .eq("prep_run_id", prepRunId)
          .order("rank"),
        admin
          .from("dj_prep_selections")
          .select("planning_song_id, track_id, decision")
          .eq("prep_run_id", prepRunId),
      ]);
      matches = ((m.data as unknown as typeof matches) ?? []).map((row) => ({
        ...row,
        dj_library_tracks: Array.isArray(row.dj_library_tracks)
          ? (row.dj_library_tracks[0] ?? null)
          : row.dj_library_tracks,
      }));
      selections = (s.data as unknown as typeof selections) ?? [];

      // Last played from dj_library_play_history (no schema change).
      const trackIds = [...new Set(matches.map((x) => x.track_id).filter(Boolean))];
      for (let i = 0; i < trackIds.length; i += 25) {
        const slice = trackIds.slice(i, i + 25);
        await Promise.all(
          slice.map(async (tid) => {
            const { data: play } = await admin
              .from("dj_library_play_history")
              .select("played_at")
              .eq("track_id", tid)
              .order("played_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            if (play?.played_at) lastPlayedByTrack.set(tid, play.played_at as string);
          }),
        );
      }
    }

    const selMap = new Map(selections.map((x) => [x.planning_song_id, x]));
    const matchBySong = new Map<string, typeof matches>();
    for (const m of matches) {
      const list = matchBySong.get(m.planning_song_id) ?? [];
      list.push(m);
      matchBySong.set(m.planning_song_id, list);
    }

    sections = (planningSections ?? []).map((sec) => {
      const secSongs = (songs ?? [])
        .filter((song) => song.section_id === sec.id)
        .map((song) => {
          const sel = selMap.get(song.id as string);
          const cands = (matchBySong.get(song.id as string) ?? []).map((c) => ({
            trackId: c.track_id,
            score: Number(c.score),
            rank: c.rank,
            relativePath: c.dj_library_tracks?.relative_path ?? "",
            bpm: c.dj_library_tracks?.bpm != null ? Number(c.dj_library_tracks.bpm) : null,
            durationMs: c.dj_library_tracks?.duration_ms ?? null,
            versionLabel: c.version_label,
            playCountSerato: (c.dj_library_tracks?.play_count_serato as number | null) ?? 0,
            lastPlayedAt: lastPlayedByTrack.get(c.track_id) ?? null,
          }));
          const decision = (sel?.decision as "pick" | "skip" | "missing" | undefined) ?? null;
          return {
            planningSongId: song.id as string,
            title: song.title as string,
            artist: (song.artist as string | null) ?? null,
            mustPlay: Boolean(song.must_play),
            doNotPlay: Boolean(song.do_not_play),
            durationMs: (song.duration_ms as number | null) ?? null,
            decision,
            selectedTrackId: (sel?.track_id as string | null) ?? null,
            candidates: cands,
          };
        });
      const missingCount = secSongs.filter(
        (s) => !s.doNotPlay && (s.decision === "missing" || (!s.decision && s.candidates.length === 0)),
      ).length;
      return {
        sectionId: sec.id as string,
        name: (sec.title as string) || "Untitled",
        sortOrder: (sec.sort_order as number) ?? 0,
        missingCount,
        songs: secSongs,
      };
    });
  }

  return (
    <div className="p-4 md:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href={`/events/${eventId}`} className="text-xs text-brand hover:underline">
            ← Event
          </Link>
          <h1 className="text-xl font-semibold mt-1">Prep · {event.name as string}</h1>
          <p className="text-sm text-zinc-500">
            Match requested songs to files on one computer, then export a Serato crate or m3u8.
          </p>
        </div>
      </div>

      {setupNeeded ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          One-time setup needed: apply migration <code>00255_dj_library_and_prep.sql</code>, then pair a Mac under{" "}
          <Link href="/account/library" className="underline">
            My Account → Music Library
          </Link>
          .
        </div>
      ) : (
        <PrepBoard
          eventId={eventId}
          devices={(devices ?? []).map((d) => ({
            id: d.id as string,
            label: d.label as string,
          }))}
          selectedDeviceId={deviceId}
          prepRunId={prepRunId}
          sections={sections}
        />
      )}
    </div>
  );
}
