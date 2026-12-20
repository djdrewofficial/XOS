import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MUSIC_TAB_PLAYLIST_MIN_SONGS,
  WEDDING_2026_PLAYLIST_TITLES,
  WEDDING_2026_TEMPLATE_ID,
  buildPlaylists,
  isMusicTabPlaylist,
  isMusicTabPlaylistRow,
  titleLooksLikePlaylistMoment,
} from "./planningPlaylists.ts";
import { assignDemoSongsToSections } from "./demoModeAnswers.ts";
import { DEMO_SONGS } from "./demoModeSeed.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("playlist moments schema + cloning", () => {
  it("adds is_playlist on template and event sections in 00241 (after PR 95's 00240)", () => {
    assert.equal(existsSync(join(root, "supabase/migrations/00241_planning_playlist_moments.sql")), true);
    const mig = readFileSync(join(root, "supabase/migrations/00241_planning_playlist_moments.sql"), "utf8");
    assert.match(mig, /planning_template_sections[\s\S]*is_playlist boolean not null default false/);
    assert.match(mig, /planning_sections[\s\S]*is_playlist boolean not null default false/);
    assert.match(mig, /00240/);
    assert.match(mig, new RegExp(WEDDING_2026_TEMPLATE_ID));
    for (const title of WEDDING_2026_PLAYLIST_TITLES) {
      assert.match(mig, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    // Backfill title list is only the four playlist moments (comments may mention exclusions).
    const titleList = mig.slice(mig.indexOf("title in ("), mig.indexOf(");", mig.indexOf("title in (")));
    assert.doesNotMatch(titleList, /Must Play/);
    assert.doesNotMatch(titleList, /Don.t Play/);
    assert.doesNotMatch(titleList, /First Dance/);
    assert.doesNotMatch(titleList, /Slow Dance/);
  });

  it("copies is_playlist when seeding from a template", () => {
    const lib = readFileSync(join(root, "src/lib/planning.ts"), "utf8");
    assert.match(lib, /is_playlist: Boolean\(ts\.is_playlist\)/);
    assert.match(lib, /is_playlist: Boolean\(sec\.is_playlist\)/);
  });

  it("exposes is_playlist on MCP event section patches", () => {
    const edits = readFileSync(join(root, "src/lib/officeEdits.ts"), "utf8");
    assert.match(edits, /"is_playlist"/);
    const mcp = readFileSync(join(root, "docs/mcp.md"), "utf8");
    assert.match(mcp, /is_playlist/);
  });
});

describe("isMusicTabPlaylist", () => {
  it("requires songs_enabled and (null/unlimited or song_limit >= 10); limits 1-9 fail", () => {
    assert.equal(MUSIC_TAB_PLAYLIST_MIN_SONGS, 10);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: null }), true);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: undefined }), true);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 10 }), true);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 20 }), true);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 50 }), true);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 1 }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 5 }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 9 }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: false, songLimit: null }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: false, songLimit: 20 }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: 20, deletedByHost: true }), false);
    assert.equal(isMusicTabPlaylist({ songsEnabled: true, songLimit: null, deletedByHost: true }), false);
    assert.equal(
      isMusicTabPlaylistRow({ songs_enabled: true, song_limit: null, deleted_by_host_at: null }),
      true,
    );
    assert.equal(
      isMusicTabPlaylistRow({ songs_enabled: true, song_limit: 10, deleted_by_host_at: null }),
      true,
    );
    assert.equal(
      isMusicTabPlaylistRow({ songs_enabled: true, song_limit: 10, deleted_by_host_at: "2026-01-01" }),
      false,
    );
  });

  it("does not use is_playlist or title matching for Music-tab membership", () => {
    const helper = readFileSync(join(root, "src/lib/planningPlaylists.ts"), "utf8");
    assert.match(helper, /null\/unlimited OR song_limit >= 10/);
    assert.doesNotMatch(helper, /filter\(\(s\) => s\.isPlaylist/);
    const loader = readFileSync(join(root, "src/lib/mobilePlaylists.ts"), "utf8");
    assert.match(loader, /songs_enabled/);
    assert.doesNotMatch(loader, /is_playlist/);
  });
});

describe("buildPlaylists", () => {
  const sections = [
    { id: "p1", title: "Cocktail Vibes", songsEnabled: true, songLimit: 20, guestEnabled: true, sortOrder: 1 },
    { id: "p2", title: "Dinner Music", songsEnabled: true, songLimit: 20, guestEnabled: false, sortOrder: 2 },
    { id: "open", title: "Open Vibes", songsEnabled: true, songLimit: null, guestEnabled: true, sortOrder: 2.5 },
    { id: "fd", title: "First Dance", songsEnabled: true, songLimit: 1, guestEnabled: true, sortOrder: 3 },
    { id: "small", title: "Must Play", songsEnabled: true, songLimit: 5, guestEnabled: true, sortOrder: 4 },
    { id: "off", title: "Hidden Playlist", songsEnabled: false, songLimit: 50, guestEnabled: true, sortOrder: 6 },
    {
      id: "gone",
      title: "Old Cocktail",
      songsEnabled: true,
      songLimit: 20,
      guestEnabled: true,
      deletedByHost: true,
      sortOrder: 0,
    },
  ];
  const songs = [
    { id: "s1", sectionId: "p1", title: "Levitating", artist: "Dua Lipa", sortOrder: 1 },
    { id: "s2", sectionId: "p1", title: "Blinding Lights", artist: "The Weeknd", sortOrder: 0 },
    { id: "s3", sectionId: "p2", title: "Fly Me to the Moon", artist: "Sinatra", sortOrder: 0 },
    { id: "s4", sectionId: "fd", title: "At Last", artist: "Etta", sortOrder: 0 },
    { id: "s5", sectionId: "open", title: "Party Rock", artist: "LMFAO", sortOrder: 0 },
  ];

  it("groups ordered songs under null-or-10+ playlist moments only", () => {
    const playlists = buildPlaylists({ sections, songs, role: "host" });
    assert.equal(playlists.length, 3);
    assert.equal(playlists[0].sectionId, "p1");
    assert.deepEqual(
      playlists[0].songs.map((s) => s.title),
      ["Blinding Lights", "Levitating"],
    );
    assert.equal(playlists[1].title, "Dinner Music");
    assert.equal(playlists[1].songs.length, 1);
    assert.equal(playlists[2].sectionId, "open");
    assert.equal(playlists[2].songLimit, null);
    assert.equal(playlists[2].songs.length, 1);
  });

  it("passes artworkUrl and previewUrl through (including null)", () => {
    const playlists = buildPlaylists({
      role: "host",
      sections: [{ id: "p1", title: "Cocktail Vibes", songsEnabled: true, songLimit: 20, sortOrder: 0 }],
      songs: [
        {
          id: "s1",
          sectionId: "p1",
          title: "Levitating",
          artist: "Dua Lipa",
          sortOrder: 0,
          artworkUrl: "https://i.scdn.co/image/abc",
          previewUrl: "https://p.example/a.mp3",
        },
        {
          id: "s2",
          sectionId: "p1",
          title: "Manual Song",
          artist: null,
          sortOrder: 1,
          artworkUrl: null,
          previewUrl: null,
        },
      ],
    });
    assert.equal(playlists[0].songs[0].artworkUrl, "https://i.scdn.co/image/abc");
    assert.equal(playlists[0].songs[0].previewUrl, "https://p.example/a.mp3");
    assert.equal(playlists[0].songs[1].artworkUrl, null);
    assert.equal(playlists[0].songs[1].previewUrl, null);
  });

  it("includes null, 10, 20, and 50 and excludes limits 1-9", () => {
    const cases = [null, 10, 20, 50].map((limit, i) => ({
      id: `ok${i}`,
      title: `Limit ${limit}`,
      songsEnabled: true,
      songLimit: limit,
      sortOrder: i,
    }));
    const excluded = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((limit, i) => ({
      id: `no${i}`,
      title: `Limit ${limit}`,
      songsEnabled: true,
      songLimit: limit,
      sortOrder: 100 + i,
    }));
    const playlists = buildPlaylists({
      sections: [...cases, ...excluded],
      songs: [],
      role: "host",
    });
    assert.deepEqual(
      playlists.map((p) => p.sectionId),
      ["ok0", "ok1", "ok2", "ok3"],
    );
  });

  it("hides non-guest playlists from guests", () => {
    const playlists = buildPlaylists({ sections, songs, role: "guest" });
    assert.equal(playlists.length, 2);
    assert.deepEqual(
      playlists.map((p) => p.sectionId),
      ["p1", "open"],
    );
  });

  it("recognizes clear playlist-moment titles (docs/heuristic only)", () => {
    assert.equal(titleLooksLikePlaylistMoment("Ceremony Prelude (Guest Arrival)"), true);
    assert.equal(titleLooksLikePlaylistMoment("Cocktail Vibes"), true);
    assert.equal(titleLooksLikePlaylistMoment("Dinner Music"), true);
    assert.equal(titleLooksLikePlaylistMoment("Dance Floor Suggestions"), true);
    assert.equal(titleLooksLikePlaylistMoment("First Dance"), false);
    assert.equal(titleLooksLikePlaylistMoment("Don't Play"), false);
    assert.equal(titleLooksLikePlaylistMoment("Must Play Songs"), false);
  });
});

describe("demo songs prefer playlist moments", () => {
  it("still fills playlist sections by title and prefers Music-tab playlist order", () => {
    const sections = [
      { id: "fd", title: "First Dance", songs_enabled: true, song_limit: 1 },
      { id: "ck", title: "Cocktail Vibes", songs_enabled: true, song_limit: 20 },
      { id: "dn", title: "Dinner Music", songs_enabled: true, song_limit: null },
      { id: "small", title: "Must Play Songs", songs_enabled: true, song_limit: 5 },
    ];
    const placed = assignDemoSongsToSections(sections, DEMO_SONGS);
    const bySection = new Map<string, number>();
    for (const row of placed) bySection.set(row.section_id, (bySection.get(row.section_id) ?? 0) + 1);
    assert.ok((bySection.get("ck") ?? 0) > 0);
    assert.ok((bySection.get("dn") ?? 0) > 0);
    assert.ok((bySection.get("fd") ?? 0) > 0);
  });
});

describe("mobile playlist API contract", () => {
  it("ships playlists GET + song mutation route", () => {
    assert.equal(existsSync(join(root, "src/app/api/mobile/events/[eventId]/playlists/route.ts")), true);
    assert.equal(existsSync(join(root, "src/app/api/mobile/planning/songs/route.ts")), true);
    const songsRoute = readFileSync(join(root, "src/app/api/mobile/planning/songs/route.ts"), "utf8");
    assert.match(songsRoute, /action === "add"/);
    assert.match(songsRoute, /action === "remove"/);
    assert.match(songsRoute, /action === "reorder"/);
    const content = readFileSync(join(root, "src/app/api/mobile/events/[eventId]/content/route.ts"), "utf8");
    assert.match(content, /playlists/);
    assert.match(content, /null\/unlimited or song_limit >=/);
  });

  it("staff UI keeps legacy playlist toggle; Music-tab membership uses song_limit rule", () => {
    const template = readFileSync(join(root, "src/components/planner/TemplateBuilder.tsx"), "utf8");
    assert.match(template, /Playlist moment/);
    assert.match(template, /is_playlist/);
    const settings = readFileSync(join(root, "src/components/planner/SectionSettings.tsx"), "utf8");
    assert.match(settings, /isPlaylist/);
    assert.match(settings, /Playlist moment/);
    const notes = readFileSync(join(root, "src/components/planner/SectionMomentNotes.tsx"), "utf8");
    assert.match(notes, /EventPlaylistsPanel/);
    assert.match(notes, /no limit, or a limit of 10 or more/);
    const eventPage = readFileSync(join(root, "src/app/(app)/events/[id]/page.tsx"), "utf8");
    assert.match(eventPage, /isMusicTabPlaylistRow/);
    const fieldStaff = readFileSync(join(root, "src/app/(app)/events/[id]/fieldStaffLoader.ts"), "utf8");
    assert.match(fieldStaff, /isMusicTabPlaylistRow/);
  });
});
